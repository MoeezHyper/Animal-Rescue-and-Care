// Reads assets/models/models.json (written by the model export scripts) with
// tolerant accessors, falling back to the values app.py hard-codes. Pure (no
// RN imports) so the Node test harness can use it.

// Keys used by the JS layer, with the aliases an export script might use.
const ALIASES = {
  cat_dog_detection: ['cat_dog_detection', 'species', 'detection'],
  pet_breed: ['pet_breed', 'breed'],
  cat_eyes_disease: ['cat_eyes_disease', 'cat_eye_disease', 'eye_cat'],
  dog_eyes_disease: ['dog_eyes_disease', 'dog_eye_disease', 'eye_dog'],
  yamnet: ['yamnet'],
  audio_head: ['audio_head', 'audio_classifier', 'species_head'],
  cat_emotion_rf: ['cat_emotion_rf', 'cat_emotion', 'emotion_cat'],
  dog_emotion_rf: ['dog_emotion_rf', 'dog_emotion', 'emotion_dog'],
};

function findEntry(json, key) {
  if (!json || typeof json !== 'object') return null;
  const names = ALIASES[key] || [key];
  const containers = [json, json.models].filter((c) => c && typeof c === 'object');
  for (const container of containers) {
    if (Array.isArray(container)) {
      const hit = container.find((m) => m && (names.includes(m.key) || names.includes(m.name) || names.includes(m.id)
        || (typeof m.file === 'string' && names.some((n) => m.file.replace(/\.[a-z0-9]+$/i, '') === n))));
      if (hit) return hit;
    } else {
      for (const n of names) if (container[n] && typeof container[n] === 'object') return container[n];
    }
  }
  return null;
}

/** {0:'Cat',1:'Dog'} or ['Cat','Dog'] -> ['Cat','Dog']. */
function toLabelArray(value) {
  if (Array.isArray(value)) return value.map(String);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b);
    if (keys.length) return keys.map((k) => String(value[k]));
  }
  return null;
}

function firstNumber(...values) {
  for (let v of values) {
    if (Array.isArray(v)) v = v.length === 4 ? v[1] : v[0]; // [S,S] or NHWC [1,S,S,3]
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * @param {object} json parsed models.json (may be null)
 */
export function createModelMeta(json) {
  return {
    raw: json,
    entry: (key) => findEntry(json, key),

    /** Square input size of a YOLO model (fallback: app.py/export defaults). */
    inputSize(key, fallback) {
      const e = findEntry(json, key) || {};
      return firstNumber(e.inputSize, e.input_size, e.imgsz, e.size, e.input && e.input.shape, e.inputShape) || fallback;
    },

    /**
     * True when the exported YOLO model carries the server's rectangular
     * letterbox shapes (multi-signature file: models.json letterbox "rect").
     */
    letterboxAuto(key) {
      const e = findEntry(json, key) || {};
      return e.letterbox === 'rect' || (Array.isArray(e.signatures) && e.signatures.length > 1);
    },

    /** Letterbox stride (ultralytics model stride; 32 for YOLOv8). */
    stride(key) {
      const e = findEntry(json, key) || {};
      return firstNumber(e.stride) || 32;
    },

    /** Signature keys of a multi-shape model (e.g. ['h640_w640', 'h608_w640', ...]); [] otherwise. */
    signatures(key) {
      const e = findEntry(json, key) || {};
      return Array.isArray(e.signatures) ? e.signatures.map((s) => (typeof s === 'string' ? s : s && s.key)).filter(Boolean) : [];
    },

    /** Class labels by index, or the fallback. */
    labels(key, fallback) {
      const e = findEntry(json, key) || {};
      return toLabelArray(e.labels) || toLabelArray(e.names) || toLabelArray(e.classes) || fallback;
    },

    /** Index of YAMNet's [*, 1024] embedding output, or null to pick it by shape. */
    embeddingOutputIndex() {
      const e = findEntry(json, 'yamnet') || {};
      const v = [e.embeddingOutputIndex, e.embedding_output_index, json && json.embeddingOutputIndex]
        .find((x) => Number.isInteger(x));
      return v === undefined ? null : v;
    },

    /** YAMNet's fixed input length in samples (15600 for the exported model). */
    yamnetInputSamples(fallback) {
      const e = findEntry(json, 'yamnet') || {};
      return firstNumber(e.inputSamples, e.input_samples, e.inputSize, e.input_size) || fallback;
    },
  };
}
