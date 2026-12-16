"""Python reference of the ON-DEVICE inference pipeline.

The phone runs the exported TFLite/JSON models (frontend/assets/models) and
re-implements app.py's pre/post-processing in JavaScript. This module is the
executable specification of that pipeline, used to compute the expected
self-test outputs and to verify the exported models:

  * Images (YOLOv8): exactly app.py's prepare_inference_image (decode with
    EXIF orientation -> RGB -> longest side capped at 640 px with PIL Lanczos
    -> JPEG quality-90 round trip), which the native module reproduces
    (runImageModel defaults maxDim=640, jpegQuality=90) -> ultralytics
    LetterBox(imgsz, auto=True, stride=32), exactly what app.py's .pt predict
    does (cv2 INTER_LINEAR resize so the long side is imgsz, short side padded
    with 114 to the next multiple of 32, centred; /255, NHWC float32) -> the
    multi-shape TFLite's signature for that input shape (h{H}_w{W}) -> output
    [1, 4+nc, N] (xywh normalised to the input width/height) ->
    ultralytics-equivalent class-aware NMS -> scale_boxes into the prepared
    image's pixels. The remaining difference from the server is the fp16
    TFLite weights (vs the fp32 PyTorch .pt).
  * Audio: decode to 16 kHz mono float32 (librosa here, the native decoder on
    the phone) -> app.py's per-path preprocessing -> fixed-input YAMNet TFLite
    run once per 0.48 s hop -> mean embedding -> TFLite species head / JSON
    random forest.

DeviceApp patches a private instance of app.py with these model adapters, so
every threshold, label, message and response shape still comes from app.py
itself: the expected JSON is exactly what the Flask endpoint would return if
its models were the on-device ones.
"""
import json
import os

import cv2
import numpy as np

from common import (ASSETS_DIR, LETTERBOX_PAD, YAMNET_HOP, YAMNET_WINDOW, YOLO_MODELS, YOLO_NMS_DEFAULTS,
                    load_app, read_json, tflite_interpreter)


# ─── YOLOv8 ──────────────────────────────────────────────────────────────────
def letterbox(rgb, new_shape, auto=False, stride=32, interpolation=cv2.INTER_LINEAR):
    """ultralytics LetterBox(new_shape, auto, stride) (center=True, scaleup=True, pad 114).

    new_shape is an int (square) or (height, width). auto=True is the minimum rectangle the
    predictor uses for .pt models: the padding is reduced modulo `stride`. Python's round()
    is round-half-to-even (also numpy's); the device uses the same rule.
    Returns (img uint8 [H, W, 3], ratio, pad_x, pad_y).
    """
    th, tw = (new_shape, new_shape) if isinstance(new_shape, int) else new_shape
    h, w = rgb.shape[:2]
    r = min(th / h, tw / w)
    new_w, new_h = round(w * r), round(h * r)
    dw, dh = tw - new_w, th - new_h
    if auto:
        dw, dh = dw % stride, dh % stride
    dw, dh = dw / 2, dh / 2
    img = rgb if (w, h) == (new_w, new_h) else cv2.resize(rgb, (new_w, new_h), interpolation=interpolation)
    top, bottom = round(dh - 0.1), round(dh + 0.1)
    left, right = round(dw - 0.1), round(dw + 0.1)
    img = cv2.copyMakeBorder(img, top, bottom, left, right, cv2.BORDER_CONSTANT, value=(LETTERBOX_PAD,) * 3)
    return img, r, left, top


def letterbox_square(rgb, size, interpolation=cv2.INTER_LINEAR):
    """Centred square letterbox, identical to ultralytics LetterBox(auto=False) (legacy path)."""
    return letterbox(rgb, size, auto=False, interpolation=interpolation)


def letterbox_rect(rgb, size, stride=32, interpolation=cv2.INTER_LINEAR):
    """What app.py's .pt predict does: ultralytics LetterBox(size, auto=True, stride=32)."""
    return letterbox(rgb, size, auto=True, stride=stride, interpolation=interpolation)


def scale_boxes_np(in_hw, boxes, orig_hw):
    """ultralytics.utils.ops.scale_boxes (ratio_pad=None, padding=True) + clip_boxes, xyxy."""
    gain = min(in_hw[0] / orig_hw[0], in_hw[1] / orig_hw[1])
    pad_x = round((in_hw[1] - round(orig_hw[1] * gain)) / 2 - 0.1)
    pad_y = round((in_hw[0] - round(orig_hw[0] * gain)) / 2 - 0.1)
    out = boxes.copy()
    out[:, [0, 2]] = np.clip((out[:, [0, 2]] - pad_x) / gain, 0, orig_hw[1])
    out[:, [1, 3]] = np.clip((out[:, [1, 3]] - pad_y) / gain, 0, orig_hw[0])
    return out


def nms_numpy(boxes, scores, iou_thres):
    """Greedy NMS with torchvision semantics (suppress IoU > threshold)."""
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = (x2 - x1) * (y2 - y1)
    order = np.argsort(-scores, kind='stable')
    keep = []
    while order.size:
        i = order[0]
        keep.append(int(i))
        rest = order[1:]
        xx1 = np.maximum(x1[i], x1[rest])
        yy1 = np.maximum(y1[i], y1[rest])
        xx2 = np.minimum(x2[i], x2[rest])
        yy2 = np.minimum(y2[i], y2[rest])
        inter = np.clip(xx2 - xx1, 0, None) * np.clip(yy2 - yy1, 0, None)
        iou = inter / (areas[i] + areas[rest] - inter)
        order = rest[iou <= iou_thres]
    return np.array(keep, dtype=np.int64)


def yolo_postprocess(output, in_hw, conf_thres, orig_hw,
                     iou_thres=YOLO_NMS_DEFAULTS['iou'], max_det=YOLO_NMS_DEFAULTS['maxDet'],
                     agnostic=YOLO_NMS_DEFAULTS['agnostic']):
    """ultralytics non_max_suppression (multi_label=False) + scale_boxes + clip.

    output: raw TFLite output [1, 4+nc, N] with xywh normalised to the input (in_hw =
    (H, W) of the letterboxed input; AutoBackend multiplies x by W and y by H).
    Returns (xyxy [k,4], conf [k], cls [k]) in orig_hw pixels, by descending confidence.
    """
    pred = np.asarray(output, dtype=np.float32).reshape(output.shape[-2], output.shape[-1]).T  # [N, 4+nc]
    cls_scores = pred[:, 4:]
    conf = cls_scores.max(axis=1)
    keep = conf > conf_thres
    pred, cls_scores, conf = pred[keep], cls_scores[keep], conf[keep]
    if not len(pred):
        return np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, np.int64)
    cls = cls_scores.argmax(axis=1)
    xywh = pred[:, :4] * np.array([in_hw[1], in_hw[0], in_hw[1], in_hw[0]], np.float32)  # -> input pixels
    boxes = np.empty_like(xywh)
    boxes[:, 0] = xywh[:, 0] - xywh[:, 2] / 2
    boxes[:, 1] = xywh[:, 1] - xywh[:, 3] / 2
    boxes[:, 2] = xywh[:, 0] + xywh[:, 2] / 2
    boxes[:, 3] = xywh[:, 1] + xywh[:, 3] / 2
    if len(conf) > YOLO_NMS_DEFAULTS['maxNms']:
        top = np.argsort(-conf, kind='stable')[:YOLO_NMS_DEFAULTS['maxNms']]
        boxes, conf, cls = boxes[top], conf[top], cls[top]
    offset = 0 if agnostic else cls[:, None].astype(np.float32) * YOLO_NMS_DEFAULTS['maxWh']
    idx = nms_numpy(boxes + offset, conf, iou_thres)[:max_det]
    boxes, conf, cls = boxes[idx], conf[idx], cls[idx]
    return scale_boxes_np(in_hw, boxes, orig_hw), conf, cls


class _Boxes:
    """Just enough of ultralytics.engine.results.Boxes for app.py."""

    def __init__(self, xyxy, conf, cls):
        self.xyxy, self.conf, self.cls = xyxy, conf.astype(np.float32), cls.astype(np.float32)

    def __len__(self):
        return len(self.conf)


class _Result:
    def __init__(self, boxes):
        self.boxes = boxes


class TFLiteYolo:
    """Callable stand-in for an ultralytics YOLO model, backed by the exported TFLite.

    letterbox='rect' (default) runs app.py's LetterBox(auto=True, stride=32) and the matching
    signature of the multi-shape model through a single-signature view (what the native module
    does); 'square' is the legacy fixed-size path (square signature only).
    """

    def __init__(self, name, interpolation=cv2.INTER_LINEAR, assets_dir=ASSETS_DIR, letterbox='rect',
                 max_interpreters=6):
        import yolo_shapes
        meta = read_json(os.path.join(assets_dir, 'models.json'))['models'][name]
        self.name = name
        self.size = meta['inputSize']
        self.stride = meta.get('stride', 32)
        self.default_conf = YOLO_MODELS[name]['predict']['conf']
        self.names = {i: lbl for i, lbl in enumerate(meta['labels'])}
        self.interpolation = interpolation
        self.mode = letterbox
        with open(os.path.join(assets_dir, meta['file']), 'rb') as fh:
            self._data = fh.read()
        self._sigs = yolo_shapes.signature_subgraphs(self._data)
        self._view = yolo_shapes.single_signature_view
        self._interps = {}  # signature key -> interpreter (LRU, like the native view cache)
        self._max = max_interpreters
        self.calls = []  # debug trail: one entry per call

    def interpreter(self, key):
        it = self._interps.pop(key, None)
        if it is None:
            if self._sigs:
                if key not in self._sigs:
                    raise KeyError(f'{self.name}: no signature {key}')
                it = tflite_interpreter(None, content=self._view(self._data, key))
            else:
                it = tflite_interpreter(None, content=self._data)
            while len(self._interps) >= self._max:
                self._interps.pop(next(iter(self._interps)))
        self._interps[key] = it
        return it

    def letterbox(self, rgb):
        if self.mode == 'rect':
            return letterbox_rect(rgb, self.size, self.stride, self.interpolation)
        return letterbox_square(rgb, self.size, self.interpolation)

    def raw(self, rgb):
        """(output [1, 4+nc, N], geometry) for an RGB image (the prepared image)."""
        img, r, px, py = self.letterbox(rgb)
        h_in, w_in = img.shape[:2]
        key = f'h{h_in}_w{w_in}'
        it = self.interpreter(key)
        x = (img.astype(np.float32) / 255.0)[None]
        it.set_tensor(it.get_input_details()[0]['index'], x)
        it.invoke()
        out = it.get_tensor(it.get_output_details()[0]['index'])
        geo = {'ratio': r, 'padX': px, 'padY': py, 'inputHeight': h_in, 'inputWidth': w_in, 'signature': key,
               'resizedWidth': round(rgb.shape[1] * r), 'resizedHeight': round(rgb.shape[0] * r)}
        return out, geo

    def __call__(self, image, verbose=False, conf=None, **_kwargs):
        rgb = image
        h, w = rgb.shape[:2]
        out, geo = self.raw(rgb)
        conf = self.default_conf if conf is None else conf
        xyxy, scores, cls = yolo_postprocess(out, (geo['inputHeight'], geo['inputWidth']), conf, (h, w))
        self.calls.append({'model': self.name, 'conf': conf, **geo,
                           'detections': [[self.names[int(c)], round(float(s), 4)] for s, c in zip(scores, cls)][:10]})
        return [_Result(_Boxes(xyxy, scores, cls))]


# ─── Audio ───────────────────────────────────────────────────────────────────
class _Eager:
    def __init__(self, arr):
        self._arr = arr

    def numpy(self):
        return self._arr


def yamnet_hop_windows(waveform):
    """Zero-pad exactly like YAMNet's own pad_waveform and cut 15600-sample windows every 7680 samples."""
    n = len(waveform)
    pad = YAMNET_WINDOW - n if n < YAMNET_WINDOW else (YAMNET_HOP - (n - YAMNET_WINDOW) % YAMNET_HOP) % YAMNET_HOP
    padded = np.pad(np.asarray(waveform, dtype=np.float32), (0, pad))
    return [padded[s:s + YAMNET_WINDOW] for s in range(0, len(padded) - YAMNET_WINDOW + 1, YAMNET_HOP)]


class ChunkedYamnet:
    """Stand-in for the TF-Hub YAMNet: returns (scores=None, embeddings [frames, 1024], None)."""

    def __init__(self, assets_dir=ASSETS_DIR):
        meta = read_json(os.path.join(assets_dir, 'models.json'))['models']['yamnet']
        self.interp = tflite_interpreter(os.path.join(assets_dir, meta['file']))
        self.emb_index = self.interp.get_output_details()[meta['embeddingOutputIndex']]['index']

    def embed(self, waveform):
        rows = []
        for window in yamnet_hop_windows(waveform):
            self.interp.set_tensor(self.interp.get_input_details()[0]['index'], window)
            self.interp.invoke()
            rows.append(self.interp.get_tensor(self.emb_index).reshape(-1))
        return np.stack(rows).astype(np.float32)

    def __call__(self, waveform_tensor):
        wave = waveform_tensor.numpy() if hasattr(waveform_tensor, 'numpy') else np.asarray(waveform_tensor)
        return None, _Eager(self.embed(wave)), None


class TFLiteHead:
    """Stand-in for audio_classifier.keras: [1, 1024] embedding -> [1, 3] softmax."""

    def __init__(self, assets_dir=ASSETS_DIR):
        meta = read_json(os.path.join(assets_dir, 'models.json'))['models']['audio_head']
        self.interp = tflite_interpreter(os.path.join(assets_dir, meta['file']))

    def __call__(self, input_tensor, training=False):
        x = input_tensor.numpy() if hasattr(input_tensor, 'numpy') else np.asarray(input_tensor)
        self.interp.set_tensor(self.interp.get_input_details()[0]['index'], x.astype(np.float32).reshape(1, -1))
        self.interp.invoke()
        return self.interp.get_tensor(self.interp.get_output_details()[0]['index'])


class JsonForest:
    """Evaluates the exported random-forest JSON exactly like sklearn predict_proba.

    sklearn casts features to float32 and compares them with float64
    thresholds. The export stores each threshold as the largest float32 <= the
    sklearn value, so comparing float32 feature <= float32 threshold gives the
    same branch. Thresholds MUST be parsed back to float32 (np.float32 here,
    Math.fround / Float32Array in JS) because their JSON text is the shortest
    float32 round-trip form, not the exact value.
    """

    def __init__(self, path):
        data = read_json(path)
        self.classes_ = np.array(data['classes'], dtype=object)
        self.n_classes = len(data['classes'])
        self.trees = [(t['left'], t['right'], t['feature'], np.array(t['threshold'], dtype=np.float32),
                       np.array(t['leaf'], dtype=np.float64)) for t in data['trees']]

    def predict_proba(self, features):
        x2d = np.asarray(features, dtype=np.float32)
        out = np.zeros((len(x2d), self.n_classes))
        for row, x in zip(out, x2d):
            for left, right, feat, thr, leaf in self.trees:
                n = 0
                while left[n] != -1:
                    n = left[n] if x[feat[n]] <= thr[n] else right[n]
                row += leaf[feat[n]]
            row /= len(self.trees)
        return out


# ─── Device-pipeline instance of app.py ──────────────────────────────────────
def _capped_rgb(app, image_bytes):
    """app.prepare_inference_image up to (not including) its JPEG round trip."""
    from PIL import Image
    image = app.decode_image_rgb(image_bytes, max_dim=app.IMAGE_MAX_DIM)
    width, height = image.size
    if max(width, height) > app.IMAGE_MAX_DIM:
        scale = app.IMAGE_MAX_DIM / max(width, height)
        image = image.resize((max(1, int(width * scale)), max(1, int(height * scale))), Image.LANCZOS)
    return np.asarray(image)


def _jpeg_round_trip_cv2(rgb, quality=90):
    """JPEG round trip through OpenCV's encoder instead of PIL's (sensitivity probe
    for the phone's Bitmap.compress / CGImageDestination encoders)."""
    ok, buf = cv2.imencode('.jpg', cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise ValueError('JPEG re-encoding failed.')
    return cv2.cvtColor(cv2.imdecode(buf, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)


class DeviceApp:
    """A private app.py instance whose models are the exported on-device ones.

    jpeg_codec: 'pil' runs app.py's own prepare_inference_image (PIL Lanczos cap
    + PIL JPEG q90 + OpenCV decode), which is what the native module mirrors;
    'cv2' swaps only the JPEG round trip for OpenCV's encoder (sensitivity probe).
    """

    def __init__(self, module_name='device_app', interpolation=cv2.INTER_LINEAR, assets_dir=ASSETS_DIR,
                 jpeg_codec='pil', letterbox='rect'):
        app = load_app(module_name)
        self.app = app
        self.yolo = {name: TFLiteYolo(name, interpolation, assets_dir, letterbox) for name in YOLO_MODELS}
        app.cat_dog_detection_model = self.yolo['cat_dog_detection']
        app.pet_breed_model = self.yolo['pet_breed']
        app.cat_eye_disease_model = self.yolo['cat_eyes_disease']
        app.dog_eye_disease_model = self.yolo['dog_eyes_disease']
        app.yamnet_model = ChunkedYamnet(assets_dir)
        app.audio_classifier_model = TFLiteHead(assets_dir)
        app.cat_rf_model = JsonForest(os.path.join(assets_dir, 'cat_emotion_rf.json'))
        app.dog_rf_model = JsonForest(os.path.join(assets_dir, 'dog_emotion_rf.json'))
        # The native module (ImagePipeline.prepareForDetector on Android and iOS)
        # reproduces app.py's prepare_inference_image: EXIF-upright RGB, longest
        # side capped at IMAGE_MAX_DIM (640) with PIL's Lanczos, JPEG q90 round
        # trip. app.py returns BGR for ultralytics; the TFLite stand-ins take RGB.
        server_prepare = app.prepare_inference_image
        if jpeg_codec == 'pil':
            app.prepare_inference_image = lambda image_bytes: cv2.cvtColor(server_prepare(image_bytes),
                                                                           cv2.COLOR_BGR2RGB)
        elif jpeg_codec == 'cv2':
            app.prepare_inference_image = lambda image_bytes: _jpeg_round_trip_cv2(_capped_rgb(app, image_bytes))
        else:
            raise ValueError(jpeg_codec)
        app.result_cache = app.ResultCache(0)

    def trail(self):
        calls = [c for m in self.yolo.values() for c in m.calls]
        for m in self.yolo.values():
            m.calls = []
        return calls


def call_endpoint(app, kind, data, species=None, filename=None):
    """Run one app.py endpoint body directly. Returns (status, payload dict)."""
    with app.app.app_context():
        if kind == 'breed':
            tag = {'cat': 'CatBreed', 'dog': 'DogBreed'}.get(species, 'Breed')
            out = app._compute_breed(data, species, tag)
        elif kind == 'eye':
            out = app._compute_eye_disease(species, data)
        elif kind == 'emotion':
            out = app._compute_emotion(species, data, filename)
        elif kind == 'ocr':
            out = app._compute_ocr(data, data[:1024].lstrip().startswith(b'%PDF'))
        else:
            raise ValueError(kind)
        if isinstance(out, dict):
            return 200, json.loads(json.dumps(out))
        response, status = out if isinstance(out, tuple) else (out, out.status_code)
        return status, response.get_json()
