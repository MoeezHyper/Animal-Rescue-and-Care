# mobile_export — on-device models, fixtures and expected outputs

Tools that turn the ai-services models into files the phone can run
offline (`frontend/assets/models/`), and build the self-test fixtures and
expected results the app's dev self-test screen checks against
(`frontend/src/ondevice/__fixtures__/`). Nothing here changes the Flask
service; `ai-services/models/` is only read.

| Script | Does |
| --- | --- |
| `export_all.py` | Exports every model, writes `models.json`, then runs `verify_models.py` |
| `verify_models.py` | Compares each exported model with the original (report: `build/verify_report.json`) |
| `make_fixtures.py` | Downloads/converts the fixture media, writes `SOURCES.md` and `index.js` |
| `make_expected.py` | Computes `expected.json` (image/audio: the server's own output; OCR: recorded device engine output) |
| `yolo_shapes.py` | Per-letterbox-shape YOLO exports, merge into one multi-signature file per detector, bit-identity check, single-signature view |
| `make_native_fixtures.py` | Rect-letterbox + multi-shape fixtures for the module's JVM unit tests (`RectLetterboxTest`) |
| `check_js_pipelines.py` (+ `.mjs`) | Runs every `expected.json` case through the app's JS pipelines (`src/ondevice`) with a mocked native module fed by the reference model outputs / OCR recordings, judged by the self-test's own comparison rules |
| `reference.py` | Python reference of the on-device pipeline (used by the scripts above) |
| `common.py` | Paths, model specs, helpers |
| `ocr_recordings/` | ML Kit / PdfBox output recorded on the Android emulator, used for the OCR expectations |

## Environment

The scripts need the ai-services requirements (TensorFlow 2.16, ultralytics,
librosa, PyMuPDF, RapidOCR, imageio-ffmpeg) plus the exporter extras:
`ai-edge-litert`, `onnx`, `onnx2tf`, `onnxslim`, `sng4onnx`,
`onnx_graphsurgeon` (pin `onnx==1.17.0`, `protobuf==4.25.x`,
`numpy==1.26.4`). Keep the extras in a separate venv that adds
`ai-services/venv/Lib/site-packages` through a `.pth` file, so the service's
own venv is never modified. Run with `python -I` from any folder:

```
python -I export_all.py --jobs 3 # 4 x (39|47) YOLO shape exports (~1 min each, cached in build/yolo_shapes) + merge + YAMNet + head + RFs, then verification
python -I make_fixtures.py       # downloads from Wikimedia Commons (cached in build/downloads)
python -I make_expected.py       # ~2 min: server outputs + device reference (OCR cases kept unless --regen-ocr)
python -I verify_models.py       # re-run verification (uses the fixtures as test inputs)
python -I check_js_pipelines.py  # ~1 min: JS pipelines vs expected.json (needs node; prints JS_PIPELINES_VS_EXPECTED: n/n)
```

`AI_WARMUP` is forced off; app.py is imported as a module (two independent
instances: one with the real models for parity, one patched with the
exported models).

## Exported models (`frontend/assets/models/`)

| File | Input | Output | Notes |
| --- | --- | --- | --- |
| `cat_dog_detection.tflite` | `[1,H,W,3]` | `[1,6,N]` | species gate, labels `Cat, Dog`; 39 signatures |
| `pet_breed.tflite` | `[1,H,W,3]` | `[1,27,N]` | 23 breeds; 39 signatures |
| `dog_eyes_disease.tflite` | `[1,H,W,3]` | `[1,9,N]` | 5 classes; 39 signatures |
| `cat_eyes_disease.tflite` | `[1,H,W,3]` | `[1,10,N]` | 6 classes, trained at 768; 47 signatures |
| `yamnet.tflite` | `[15600]` | `[1,1024]` | embeddings only (scores head dropped), fp32 |
| `audio_head.tflite` | `[1,1024]` | `[1,3]` | `cat, dog, none` softmax |
| `cat_emotion_rf.json` / `dog_emotion_rf.json` | 1024 floats | class probabilities | see "RF format" |
| `models.json` | | | metadata for all of the above + app.py thresholds |

YOLO files have fp16 weights, YAMNet fp32, the head fp16; all take and return
float32 and use builtin ops only (CPU / XNNPACK). `N = (H/8)(W/8) + (H/16)(W/16) + (H/32)(W/32)`.

### YOLOv8 (multi-shape)

app.py calls every `.pt` model with ultralytics defaults, and for `.pt` models
the predictor letterboxes with `LetterBox(imgsz, auto=True, stride=32)`: the
long side becomes `imgsz` (640; 768 for cat eyes) and the short side is only
padded up to the next multiple of 32 (a 4:3 photo runs at 480x640). A single
square TFLite model would see padding the server never sees (that cost up to
0.12 confidence and flipped 10-16 % of labels on real photos), so each
detector ships as ONE file with one subgraph + SignatureDef per possible
letterbox shape: long side `imgsz`, short side 32..imgsz, both orientations
(`2*imgsz/32 - 1` shapes), keys `h{H}_w{W}`, input `images`, output `output0`;
signature 0 is the square shape.

`yolo_shapes.py` builds them: `ultralytics export(format='tflite', half=True,
imgsz=(H, W))` per shape (onnx2tf), then the single-subgraph flatbuffers are
merged (tflite schema `ModelT`) with byte-identical buffers stored once (all
weights are identical across shapes; only ~13 small anchor / stride /
reshape constants differ). Every signature is checked bit-identical to its
single-shape export, both through `get_signature_runner` and through the
single-signature view below.

**Single-signature view.** LiteRT applies XNNPACK to every subgraph when an
interpreter is created, i.e. the weights would be packed once per shape
(~1.9 GB, 4.5 s for 39 shapes on the host). The native module therefore
never instantiates the multi-shape file: it patches a private copy-on-write
mapping (Android `MapMode.PRIVATE`; iOS an APFS clone of the file) so that
the model's `subgraphs` vector holds only the wanted subgraph and
`signature_defs` is empty, and builds the interpreter on that
(`yolo_shapes.single_signature_view` is the Python reference; ~125 MB like a
single-shape model). One view interpreter is kept per model (an orientation
change re-creates it).

Output: rows 0-3 are `cx, cy, w, h` **normalised to the input width / height**
(multiply x by W, y by H), the rest are per-class scores; no NMS in the graph.
The phone must:

1. Reproduce app.py's `prepare_inference_image`: decode, apply the EXIF
   orientation, convert to RGB, cap the longest side at 640 px with PIL's
   Lanczos (`int(w * scale)` sizes), then a JPEG quality-90 round trip. The
   native `runImageModel` does this by default (`maxDim: 640`,
   `jpegQuality: 90`); the breed model is sensitive to the JPEG artefacts.
2. Letterbox exactly like ultralytics `LetterBox(imgsz, auto=True, stride=32)`:
   `r = min(S/h, S/w)`, resized size `(round(w*r), round(h*r))` with Python
   round-half-to-even, padding `dw, dh` reduced modulo 32 and halved,
   `left = round(dw - 0.1)`, `right = round(dw + 0.1)` (same for top/bottom),
   cv2 `INTER_LINEAR` resize (the native port is bit-exact with OpenCV 4.11,
   including its unclamped vertical weights), pad 114, divide by 255; run the
   signature `h{H}_w{W}` of the result (`runImageModel(handle, uri, {size,
   auto: true, stride: 32})`; the result reports `inputWidth/inputHeight`,
   `preparedWidth/preparedHeight`, pads and `signature`).
3. NMS like `ultralytics.utils.nms.non_max_suppression` with the arguments
   app.py uses (`models.json → predict`): best class per anchor, keep
   `score > conf`, boxes offset by `class * 7680` (class-aware), greedy
   IoU suppression `> 0.7`, at most 300 boxes, sorted by score.
4. Map boxes back like ultralytics `scale_boxes(img1, boxes, img0)` into the
   PREPARED image (what app.py hands the model): `gain = min(H/h0, W/w0)`,
   `pad = round((W - round(w0*gain))/2 - 0.1)` (same for y), clip.

The legacy square path (`{size}` only, single-shape files) still works.
The JS refuses multi-shape models when the native build does not report the
`multiShapeModels` capability (server fallback), so an OTA update can never
make an old binary load all shapes at once.

### YAMNet

Exported from the TF-Hub SavedModel (`ai-services/models/tfhub_cache`,
downloaded on first use) with a fixed `[15600]` input (one 0.96 s patch).
To reproduce a full-length YAMNet run, zero-pad the 16 kHz waveform to
`max(15600, 15600 + k*7680)` samples (smallest `k`), run one window every
7680 samples and stack the embeddings; then mean-pool as app.py does. The
framing itself is exact: the shipped fp32 weights reproduce the SavedModel's
embeddings. `export_all.py --yamnet-fp16` saves ~6.4 MB but the mean
embedding then only stays within cosine 0.997 (one near-tie ESC-50 clip
flipped its emotion label).

AAC/M4A input: ffmpeg (server) drops the encoder priming (~1024-2112 samples
at 44.1 kHz) using the MP4 edit list. A decoder that keeps it shifts the
0.48 s YAMNet framing and moves the fixtures' emotion/gate scores by up to
~0.13 (labels unchanged), so the native decoder must trim the priming
(`MediaFormat` `encoder-delay` / `encoder-padding` on Android).

### RF format

```
{ "format": "sklearn-random-forest/v1", "pet", "nFeatures": 1024,
  "classes": [...sklearn classes_...], "labels": [...app.py label per class...],
  "nTrees", "trees": [ { "left": [], "right": [], "feature": [], "threshold": [], "leaf": [[p...], ...] } ] }
```

Node `n` is a leaf when `left[n] == -1`; its probabilities are
`leaf[feature[n]]`. Otherwise go left when `float32(x[feature[n]]) <= threshold[n]`.
Thresholds are written as the largest float32 not above sklearn's float64
threshold, in shortest form — parse them back **as float32**
(`Float32Array` / `Math.fround`) and compare float32 features; the result is
then bit-identical to `predict_proba` (mean of the reached leaf rows).
Map `classes` to display labels with `labels` (cat classes are ints 0–4, dog
classes are strings).

## Fixtures and expected outputs

`make_fixtures.py` writes ≤ 1024 px JPEG q85 images, ≤ 5 s audio clips (as
22.05 kHz WAV **and** 44.1 kHz AAC `.m4a`), the three demo vet reports, a
text-layer PDF and a password-protected PDF (password `test`). Licences are
in `__fixtures__/SOURCES.md`; `index.js` `require()`s every asset.

`expected.json` holds one entry per check (`call: {fn, species}` names the
`src/ondevice` entry point). For images and audio (`reference: "server"`) the
expectation is the SERVER's own response (app.py with the original .pt /
Keras / TF-Hub / sklearn models), so the self-test is a server-parity test;
`deviceReference` + `parity` record what the Python reference of the device
pipeline returns and how far it is from the server. For OCR
(`reference: "device-recording"`) it is app.py's parser over the recorded
ML Kit / PdfBox output (ML Kit cannot run on Windows), with the RapidOCR
server result in `server` / `parity`; OCR cases are carried over
byte-identical unless `--regen-ocr` is given. Each case carries a
`tolerance` (exact labels/messages, scores within `scoreAbs` - covering the
measured device-vs-server delta and the sensitivity probe -, OCR structured
fields exact + text CER ≤ 2 %), a `margin` to the decision thresholds and a
`sensitivity` probe (OpenCV's JPEG encoder for the q90 round trip + area
letterbox resize; a different audio resampler). Cases whose margin is under
twice the tolerance are marked `fragile`.

Regenerate `expected.json` whenever app.py, a model or a fixture changes
(`appPySha256` / `modelsJsonSha256` in the file show what it was built from).
