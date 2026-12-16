// YOLOv8 post-processing + the image endpoints' decision logic.
//
// Raw model output (TFLite export, no NMS inside): [1, 4 + nc, N] with
// xywh normalised to the letterboxed input (x by its width, y by its height)
// and per-class scores already passed through a sigmoid. decodeDetections()
// reproduces ultralytics 8.4 (AutoBackend de-normalisation ->
// non_max_suppression() -> scale_boxes()), doing the arithmetic in float32
// like torch does, so the boxes and scores match what app.py reads from
// `results[0].boxes`.
//
// Input shape: app.py calls the .pt models, whose predictor letterboxes with
// LetterBox(imgsz, auto=True, stride=32): the long side becomes imgsz and the
// short side is padded only to the next multiple of 32 (a 4:3 photo runs at
// 480x640). The exported models carry one signature per such shape and the
// native module picks it (runImageModel {size, auto: true}); letterboxPlan()
// below is the same geometry, used to check the native result and for
// scale_boxes.
//
// The rest of the file ports app.py's detect_species_from_image(),
// image_species_gate(), _compute_eye_disease() and _run_breed_inference().
// They are pure functions of the detections and return Flask's payloads.
import {
  BREED_CONFIDENCE_THRESHOLD,
  CAT_BREED_CLASSES,
  CAT_EYE_DISEASE_CLASSES,
  DOG_BREED_CLASSES,
  DOG_EYE_DISEASE_CLASSES,
  EYE_DISEASE_CONFIDENCE_THRESHOLD,
  MIXED_BREED_IOU_MIN,
  MIXED_BREED_TOP1_MAX,
  MIXED_BREED_TOP2_MIN,
  PET_BREED_CLASSES,
  SPECIES_GATE_THRESHOLD,
  YOLO_DEFAULT_CONF,
  YOLO_IOU,
  YOLO_MAX_DET,
  getEyeRecommendation,
  getEyeSeverity,
} from './rules.js';
import { f32, pyCapitalize, pyFixed, pyRound, pyTitle, stableSort } from './pyCompat.js';

const MAX_WH = 7680; // ultralytics class offset for class-aware NMS
const MAX_NMS = 30000;

// ─── Letterbox geometry (ultralytics LetterBox / scale_boxes) ───────────────

/** Python round() to an integer: round half to even. */
export function roundHalfEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/**
 * ultralytics 8.4 LetterBox(new_shape=(targetHeight, targetWidth), auto, stride)
 * for a width x height image (scaleup, centred):
 *   r = min(H/h, W/w); new_unpad = (round(w*r), round(h*r));
 *   dw, dh = W - new_unpad[0], H - new_unpad[1]  (mod stride when auto);
 *   left/top = round(dw/2 - 0.1), round(dh/2 - 0.1); right/bottom = round(.. + 0.1).
 * Returns { inputWidth, inputHeight, resizedWidth, resizedHeight, padLeft, padTop, ratio, signature }.
 */
export function letterboxPlan(width, height, targetHeight, targetWidth, { auto = false, stride = 32 } = {}) {
  const r = Math.min(targetHeight / height, targetWidth / width);
  const newW = Math.max(1, roundHalfEven(width * r));
  const newH = Math.max(1, roundHalfEven(height * r));
  let dw = targetWidth - newW;
  let dh = targetHeight - newH;
  if (auto) {
    dw = ((dw % stride) + stride) % stride;
    dh = ((dh % stride) + stride) % stride;
  }
  const left = roundHalfEven(dw / 2 - 0.1);
  const right = roundHalfEven(dw / 2 + 0.1);
  const top = roundHalfEven(dh / 2 - 0.1);
  const bottom = roundHalfEven(dh / 2 + 0.1);
  const inputWidth = newW + left + right;
  const inputHeight = newH + top + bottom;
  return {
    inputWidth,
    inputHeight,
    resizedWidth: newW,
    resizedHeight: newH,
    padLeft: left,
    padTop: top,
    ratio: r,
    signature: `h${inputHeight}_w${inputWidth}`,
  };
}

/**
 * ultralytics ops.scale_boxes(img1_shape, boxes, img0_shape) with ratio_pad=None:
 *   gain = min(H1/h0, W1/w0); pad = round((W1 - round(w0*gain))/2 - 0.1), likewise y.
 */
export function scaleBoxesGeometry(inputHeight, inputWidth, height, width) {
  const gain = Math.min(inputHeight / height, inputWidth / width);
  return {
    gain,
    padX: roundHalfEven((inputWidth - roundHalfEven(width * gain)) / 2 - 0.1),
    padY: roundHalfEven((inputHeight - roundHalfEven(height * gain)) / 2 - 0.1),
  };
}

// ─── Raw output -> detections ───────────────────────────────────────────────

/**
 * Work out the tensor layout. Ultralytics exports [1, 4+nc, N]; a transposed
 * [1, N, 4+nc] layout is accepted too in case a converter changes it.
 */
function layoutOf(shape, length, numClasses) {
  if (!shape || shape.length < 2) throw new Error(`Unexpected YOLO output shape ${JSON.stringify(shape)}`);
  const rows = shape[shape.length - 2];
  const cols = shape[shape.length - 1];
  if (rows * cols !== length) {
    throw new Error(`YOLO output length ${length} does not match shape ${JSON.stringify(shape)}`);
  }
  const channels = numClasses ? 4 + numClasses : null;
  if (channels ? rows === channels : rows < cols) return { channelsFirst: true, channels: rows, anchors: cols };
  if (channels ? cols === channels : cols < rows) return { channelsFirst: false, channels: cols, anchors: rows };
  throw new Error(`YOLO output shape ${JSON.stringify(shape)} does not fit ${numClasses} classes`);
}

/**
 * Ultralytics TorchNMS.nms / torchvision.ops.nms: greedy, score-descending,
 * drop boxes whose IoU with a kept box is > iou. boxes: [x1,y1,x2,y2] (float32
 * values, already offset by class). Returns kept indices in keep order.
 */
function nms(boxes, scores, iou) {
  const n = scores.length;
  // Descending by score; equal scores keep their original order.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
  const areas = boxes.map((b) => f32(f32(b[2] - b[0]) * f32(b[3] - b[1])));
  const suppressed = new Uint8Array(n);
  const keep = [];
  const thr = f32(iou);
  for (let oi = 0; oi < n; oi++) {
    const i = order[oi];
    if (suppressed[i]) continue;
    keep.push(i);
    const bi = boxes[i];
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj];
      if (suppressed[j]) continue;
      const bj = boxes[j];
      const w = Math.max(0, f32(Math.min(bi[2], bj[2]) - Math.max(bi[0], bj[0])));
      const h = Math.max(0, f32(Math.min(bi[3], bj[3]) - Math.max(bi[1], bj[1])));
      const inter = f32(w * h);
      if (inter === 0) continue;
      const ratio = f32(inter / f32(f32(areas[i] + areas[j]) - inter));
      if (ratio > thr) suppressed[j] = 1;
    }
  }
  return keep;
}

/**
 * Decode a raw YOLOv8 output into detections in original-image pixels.
 *
 * @param {Float32Array|number[]} output  flattened model output
 * @param {number[]} shape                its shape, e.g. [1, 27, 8400]
 * @param {object} opts
 *   inputSize  model image size (640 / 768): the square input when the result
 *              has no inputWidth/inputHeight (legacy square letterbox)
 *   numClasses number of classes (optional; inferred from the shape)
 *   conf       confidence threshold (ultralytics default 0.25)
 *   iou        NMS IoU threshold (default 0.7)
 *   maxDet     max detections (default 300)
 *   letterbox  the runImageModel result: { inputWidth, inputHeight,
 *              preparedWidth, preparedHeight } (rect, exact ultralytics
 *              scale_boxes into the prepared image, like app.py) or the legacy
 *              { ratio, padX, padY, width, height } (original-image pixels)
 *   normalized true when xywh is 0..1 (TFLite export); default true
 * @returns {{cls:number, conf:number, box:number[]}[]} in NMS keep order
 */
export function decodeDetections(output, shape, opts) {
  const {
    inputSize,
    numClasses,
    conf = YOLO_DEFAULT_CONF,
    iou = YOLO_IOU,
    maxDet = YOLO_MAX_DET,
    letterbox,
    normalized = true,
  } = opts;
  const { channelsFirst, channels, anchors } = layoutOf(shape, output.length, numClasses);
  const nc = channels - 4;
  const at = channelsFirst ? (c, a) => output[c * anchors + a] : (c, a) => output[a * channels + c];
  const confThr = f32(conf);
  const lb = letterbox || {};
  const inW = lb.inputWidth > 0 ? lb.inputWidth : inputSize;
  const inH = lb.inputHeight > 0 ? lb.inputHeight : inputSize;
  // AutoBackend: x[:, [0, 2]] *= w ; x[:, [1, 3]] *= h   (w, h = model input width/height)
  const scaleX = normalized ? inW : 1;
  const scaleY = normalized ? inH : 1;

  // Candidates: best class only (multi_label=False), score > conf.
  let cand = [];
  for (let a = 0; a < anchors; a++) {
    let best = -Infinity;
    let cls = 0;
    for (let k = 0; k < nc; k++) {
      const s = at(4 + k, a);
      if (s > best) {
        best = s;
        cls = k;
      }
    }
    if (!(best > confThr)) continue;
    // AutoBackend de-normalisation (float32), then xywh -> xyxy
    const cx = f32(at(0, a) * scaleX);
    const cy = f32(at(1, a) * scaleY);
    const hw = f32(f32(at(2, a) * scaleX) / 2);
    const hh = f32(f32(at(3, a) * scaleY) / 2);
    cand.push({ cls, conf: f32(best), box: [f32(cx - hw), f32(cy - hh), f32(cx + hw), f32(cy + hh)] });
  }
  if (!cand.length) return [];
  if (cand.length > MAX_NMS) {
    cand = stableSort(cand, (x, y) => y.conf - x.conf).slice(0, MAX_NMS);
  }

  const offsetBoxes = cand.map((d) => {
    const c = f32(d.cls * MAX_WH);
    return [f32(d.box[0] + c), f32(d.box[1] + c), f32(d.box[2] + c), f32(d.box[3] + c)];
  });
  const keep = nms(offsetBoxes, cand.map((d) => d.conf), iou).slice(0, maxDet);

  // scale_boxes(): remove padding, undo the gain, clip to the target image.
  let ratio;
  let padX;
  let padY;
  let width;
  let height;
  if (lb.inputWidth > 0 && lb.inputHeight > 0 && lb.preparedWidth > 0 && lb.preparedHeight > 0) {
    // ultralytics predictor: scale_boxes(img.shape[2:], boxes, orig_img.shape), where
    // orig_img is the array app.py passed in (the capped, JPEG round-tripped image).
    width = lb.preparedWidth;
    height = lb.preparedHeight;
    ({ gain: ratio, padX, padY } = scaleBoxesGeometry(lb.inputHeight, lb.inputWidth, height, width));
  } else {
    ({ ratio = 1, padX = 0, padY = 0, width = Infinity, height = Infinity } = lb);
  }
  const gain = f32(ratio);
  const clip = (v, hi) => Math.min(Math.max(v, 0), hi);
  return keep.map((i) => {
    const d = cand[i];
    const [x1, y1, x2, y2] = d.box;
    return {
      cls: d.cls,
      conf: d.conf,
      box: [
        clip(f32(f32(x1 - padX) / gain), width),
        clip(f32(f32(y1 - padY) / gain), height),
        clip(f32(f32(x2 - padX) / gain), width),
        clip(f32(f32(y2 - padY) / gain), height),
      ],
    };
  });
}

// ─── Species gate (cat_dog_detection) ───────────────────────────────────────

/**
 * app.py detect_species_from_image(): best detection by confidence, compared
 * with SPECIES_GATE_THRESHOLD. Returns { species: 'cat'|'dog'|null, confidence }.
 */
export function speciesFromDetections(detections, names) {
  const labels = names && names.length ? names : ['Cat', 'Dog'];
  let bestConf = 0;
  let bestCls = null;
  for (const d of detections) {
    const name = d.cls < labels.length ? String(labels[d.cls] || '').toLowerCase() : '';
    if (name && d.conf > bestConf) {
      bestConf = d.conf;
      bestCls = name;
    }
  }
  if (bestConf < SPECIES_GATE_THRESHOLD) return { species: null, confidence: bestConf };
  return { species: bestCls, confidence: bestConf };
}

/**
 * app.py image_species_gate(). Returns null when the image passes, otherwise
 * { status, error, message, code, extra } (a Flask error payload).
 */
export function imageSpeciesGate(gate, expectedSpecies, subject) {
  if (gate.species === null) {
    return {
      status: 422,
      error: 'image_mismatch',
      code: 'IMAGE_MISMATCH',
      message: `No cat or dog was found in this image. Please upload a clear photo of your ${subject}.`,
      extra: { detected_species: 'none', expected_species: expectedSpecies },
    };
  }
  if (gate.species !== expectedSpecies) {
    return {
      status: 422,
      error: 'image_mismatch',
      code: 'IMAGE_MISMATCH',
      message:
        `This looks like a ${gate.species} image. Please upload a photo of your `
        + `${subject} in the ${expectedSpecies} section.`,
      extra: {
        detected_species: gate.species,
        expected_species: expectedSpecies,
        detection_confidence: pyRound(gate.confidence, 4),
      },
    };
  }
  return null;
}

// ─── Eye disease ────────────────────────────────────────────────────────────

/**
 * The part of app.py _compute_eye_disease() after the species gate.
 * Returns { payload } on success or { error: {status, error, message, code, extra} }.
 */
export function eyeDiseaseFromDetections(petType, detections) {
  const classNames = petType === 'cat' ? CAT_EYE_DISEASE_CLASSES : DOG_EYE_DISEASE_CLASSES;
  let bestConf = 0;
  let bestCls = null;
  const allDetections = {};
  for (const d of detections) {
    const clsName = d.cls < classNames.length ? classNames[d.cls] : `Class_${d.cls}`;
    if (!(clsName in allDetections) || d.conf > allDetections[clsName]) {
      allDetections[clsName] = pyRound(d.conf, 4);
    }
    if (d.conf > bestConf) {
      bestConf = d.conf;
      bestCls = clsName;
    }
  }

  if (bestCls === null || bestConf < EYE_DISEASE_CONFIDENCE_THRESHOLD) {
    const hint = petType === 'dog'
      ? 'No eye condition was detected with enough confidence. If this is a clear, '
        + 'well-lit close-up of the eye, no visible disease signs were found - '
        + 'consult a vet if symptoms persist.'
      : "Could not assess the eye with enough confidence. Please upload a clear, well-lit close-up of your cat's eye.";
    return {
      error: {
        status: 422,
        error: 'no_detection',
        code: 'NO_DETECTION',
        message: hint,
        extra: {
          best_guess: bestCls ? bestCls.split('_').join(' ') : null,
          confidence: pyRound(bestConf, 4),
        },
      },
    };
  }

  for (const cls of classNames) if (!(cls in allDetections)) allDetections[cls] = 0.0;

  let display = bestCls.split('_').join(' ');
  if (petType === 'dog') display = pyTitle(display);
  return {
    payload: {
      disease: display,
      confidence: pyRound(bestConf, 4),
      all_diseases: allDetections,
      severity: getEyeSeverity(bestCls),
      recommendation: getEyeRecommendation(bestCls),
      pet_type: petType,
    },
  };
}

// ─── Breed ──────────────────────────────────────────────────────────────────

/** app.py _format_breed_name(): 'dog_german_shepherd' -> 'German Shepherd'. */
export function formatBreedName(raw) {
  let name = raw;
  for (const prefix of ['cat_', 'dog_']) {
    if (name.startsWith(prefix)) {
      name = name.slice(prefix.length);
      break;
    }
  }
  if (name.endsWith('-cat')) name = name.slice(0, -4);
  return pyTitle(name.split('_').join(' ').split('-').join(' '));
}

/** app.py _detect_breed_species(). */
export function detectBreedSpecies(raw) {
  if (CAT_BREED_CLASSES.includes(raw)) return 'cat';
  if (DOG_BREED_CLASSES.includes(raw)) return 'dog';
  const lower = raw.toLowerCase();
  if (lower.includes('cat')) return 'cat';
  if (lower.includes('dog') || lower.includes('husky')) return 'dog';
  return 'unknown';
}

/** app.py _box_iou() (plain double maths on the float32 boxes). */
export function boxIou(a, b) {
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

const maxOf = (obj) => Math.max(...Object.values(obj));
/** First key with the largest value (Python max(d, key=d.get)). */
const argmaxKey = (obj) => {
  let bestKey = null;
  for (const k of Object.keys(obj)) if (bestKey === null || obj[k] > obj[bestKey]) bestKey = k;
  return bestKey;
};

/**
 * app.py _run_breed_inference() after both models ran.
 *
 * @param gate           speciesFromDetections() of the cat/dog detector
 * @param breedDets      decoded breed detections (conf >= BREED_CANDIDATE_CONF)
 * @param names          breed class names by index (model metadata)
 * @param speciesFilter  'cat' | 'dog' | null
 * Returns { payload } or { error }.
 */
export function breedFromDetections(gate, breedDets, names, speciesFilter) {
  const detectedSpecies = gate.species;
  const detConf = gate.confidence;
  const labels = names && names.length ? names : PET_BREED_CLASSES;

  let boxesFound = breedDets.map((d) => {
    const fallback = d.cls < PET_BREED_CLASSES.length ? PET_BREED_CLASSES[d.cls] : `class_${d.cls}`;
    const name = d.cls < labels.length && labels[d.cls] != null ? String(labels[d.cls]) : fallback;
    return { name, conf: d.conf, box: d.box };
  });

  let allDetections = {};
  for (const b of boxesFound) {
    if (!(b.name in allDetections) || b.conf > allDetections[b.name]) allDetections[b.name] = b.conf;
  }

  const topConfAny = Object.keys(allDetections).length ? maxOf(allDetections) : 0.0;
  if (detectedSpecies === null && topConfAny < 0.7) {
    return {
      error: {
        status: 422,
        error: 'image_mismatch',
        code: 'IMAGE_MISMATCH',
        message: `No cat or dog was found in this image. Please upload a clear photo of your ${speciesFilter || 'pet'}.`,
        extra: { detected_species: 'none', expected_species: speciesFilter || null },
      },
    };
  }

  if (speciesFilter) {
    const allowed = speciesFilter === 'cat' ? CAT_BREED_CLASSES : DOG_BREED_CLASSES;
    const filtered = {};
    for (const k of Object.keys(allDetections)) if (allowed.includes(k)) filtered[k] = allDetections[k];
    const hasFiltered = Object.keys(filtered).length > 0;
    const gateSaysOther = (detectedSpecies === 'cat' || detectedSpecies === 'dog') && detectedSpecies !== speciesFilter;
    const strongOther = gateSaysOther && detConf >= 0.6 && (!hasFiltered || maxOf(filtered) < 0.6);
    if ((Object.keys(allDetections).length && !hasFiltered) || strongOther) {
      const actualSpecies = gateSaysOther ? detectedSpecies : detectBreedSpecies(argmaxKey(allDetections));
      return {
        error: {
          status: 422,
          error: 'species_mismatch',
          code: 'SPECIES_MISMATCH',
          message: `This image appears to be a ${actualSpecies}. Please upload a ${speciesFilter} photo in the ${speciesFilter} section.`,
          extra: { detected_species: actualSpecies, expected_species: speciesFilter },
        },
      };
    }
    allDetections = filtered;
    boxesFound = boxesFound.filter((b) => allowed.includes(b.name));
  }

  if (!Object.keys(allDetections).length) {
    return {
      error: {
        status: 422,
        error: 'no_detection',
        code: 'NO_DETECTION',
        message: 'Could not detect any pet breed in this image. Please upload a clear photo of your pet.',
        extra: {},
      },
    };
  }

  const sortedBreeds = stableSort(Object.entries(allDetections), (a, b) => b[1] - a[1]);
  const [bestRaw, bestConf] = sortedBreeds[0];
  const bestSpecies = detectBreedSpecies(bestRaw);

  // Mixed-breed heuristic: a different breed of the same species on (roughly)
  // the same animal while the top breed isn't dominant.
  let bestBox = null;
  for (const b of boxesFound) if (b.name === bestRaw && (bestBox === null || b.conf > bestBox.conf)) bestBox = b;
  const secondary = {};
  for (const b of boxesFound) {
    if (b.name === bestRaw || detectBreedSpecies(b.name) !== bestSpecies) continue;
    if (boxIou(bestBox.box, b.box) >= MIXED_BREED_IOU_MIN && b.conf > (secondary[b.name] || 0.0)) {
      secondary[b.name] = b.conf;
    }
  }
  const secondarySorted = stableSort(Object.entries(secondary), (a, b) => b[1] - a[1]);
  const isMixed = Boolean(
    secondarySorted.length && bestConf < MIXED_BREED_TOP1_MAX && secondarySorted[0][1] >= MIXED_BREED_TOP2_MIN,
  );

  const mixedOk = isMixed && bestConf + secondarySorted[0][1] >= MIXED_BREED_TOP1_MAX;
  if (bestConf < BREED_CONFIDENCE_THRESHOLD && !mixedOk) {
    return {
      error: {
        status: 422,
        error: 'low_confidence',
        code: 'LOW_CONFIDENCE',
        message: `Breed detection confidence is too low (${pyFixed(bestConf * 100, 1)}%). Please upload a clearer photo of your pet.`,
        extra: { confidence: pyRound(bestConf, 4) },
      },
    };
  }

  const bestDisplay = formatBreedName(bestRaw);
  const topBreeds = sortedBreeds.slice(0, 5).map(([raw, conf]) => ({
    breed: formatBreedName(raw),
    confidence: pyRound(conf, 4),
    species: pyCapitalize(detectBreedSpecies(raw)),
  }));
  const topPredictions = topBreeds.map((b) => ({ breed: b.breed, confidence: b.confidence }));

  let mixedBreeds = [];
  let mixedLabel = null;
  if (isMixed) {
    mixedBreeds = [bestDisplay, ...secondarySorted.slice(0, 2).map(([n]) => formatBreedName(n))];
    mixedLabel = `${mixedBreeds.join(' / ')} mix`;
  }

  return {
    payload: {
      breed: bestDisplay,
      confidence: pyRound(bestConf, 4),
      species: pyCapitalize(bestSpecies),
      top_breeds: topBreeds,
      top_predictions: topPredictions,
      is_mixed: isMixed,
      mixed_breeds: mixedBreeds,
      mixed_label: mixedLabel,
    },
  };
}
