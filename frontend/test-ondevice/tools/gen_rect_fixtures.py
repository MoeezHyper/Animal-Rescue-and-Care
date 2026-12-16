"""Generate test-ondevice/fixtures/vision_rect.json.gz (rect letterbox / multi-shape parity).

app.py runs every .pt detector through ultralytics' predictor, which letterboxes with
LetterBox(imgsz, auto=True, stride=32): long side = imgsz, short side padded only up to
the next multiple of 32. The phone does the same (native rect letterbox + the matching
signature of the multi-shape TFLite). This fixture pins the JS half of that:

  geometry   for every image, the letterbox the native module must report
             (input shape / signature / pads) - from ultralytics LetterBox itself;
  tensors    the raw multi-shape TFLite output for that input (reference.py's
             single-signature view, exactly what the phone runs), sparse;
  detections what ultralytics' own non_max_suppression + scale_boxes (ratio_pad=None,
             img1 = the rect input, img0 = the prepared image) make of those tensors;
  expected   app.py's endpoint payloads when its models return exactly those
             ultralytics results (models replaced by replaying fakes).

The JS side (suites/vision.js) feeds the same tensors through vision.js / pipelines.js
with a mocked native module and must reproduce detections + payloads exactly.

Inputs: the self-test fixture photos (app.py prepare_inference_image: EXIF, 640 cap,
JPEG q90) and synthetic prepared images with awkward sizes (odd sides, extreme aspect
ratios, sizes whose rounding hits the stride boundary) in both orientations.

Run with the on-device tooling venv after export_all.py (needs the merged models):
    <venv>/python.exe -I test-ondevice/tools/gen_rect_fixtures.py
"""
import base64
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.abspath(os.path.join(HERE, '..', '..'))
ROOT = os.path.abspath(os.path.join(FRONTEND, '..'))
EXPORT_DIR = os.path.join(ROOT, 'ai-services', 'mobile_export')
OUT = os.path.join(FRONTEND, 'test-ondevice', 'fixtures', 'vision_rect.json.gz')
FIXTURES_DIR = os.path.join(FRONTEND, 'src', 'ondevice', '__fixtures__')

sys.path.insert(0, EXPORT_DIR)

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402

from common import YOLO_MODELS, load_app  # noqa: E402
from reference import TFLiteYolo  # noqa: E402
from ultralytics.data.augment import LetterBox  # noqa: E402
from ultralytics.engine.results import Results  # noqa: E402
from ultralytics.utils import nms as yolo_nms  # noqa: E402
from ultralytics.utils import ops as yolo_ops  # noqa: E402

PHOTOS = ['dog_stray.jpg', 'dog_shiba.jpg', 'cat_kitten.jpg', 'cat_siamese_exif6.jpg', 'dog_eye_cataract.jpg',
          'cat_eye_conjunctivitis.jpg', 'nonpet_teapot.jpg']
# (width, height) of synthetic prepared images: crops / resizes of the dog photo.
SYNTH_SIZES = [(640, 360), (360, 640), (640, 213), (213, 640), (640, 274), (500, 333), (333, 500), (641, 479),
               (479, 641), (37, 500), (500, 37), (97, 173), (640, 640), (300, 300), (617, 412)]


def b64f32(arr):
    return base64.b64encode(np.ascontiguousarray(arr, dtype=np.float32).tobytes()).decode('ascii')


def sparse(raw, keep_above=0.1):
    """Columns whose best class score could pass any threshold used (>= 0.15)."""
    c, n = raw.shape[1], raw.shape[2]
    cols = np.flatnonzero(raw[0, 4:, :].max(0) > keep_above)
    return {'shape': [1, c, n], 'anchors': cols.tolist(), 'values': b64f32(raw[0][:, cols].T.reshape(-1))}


def ultra_detect(raw, in_hw, orig_hw, conf):
    """What app.py reads from results[0].boxes: AutoBackend denormalisation (x by W, y by H),
    ultralytics NMS, then the predictor's scale_boxes(img.shape[2:], boxes, orig_img.shape)."""
    x = raw.copy()
    x[:, [0, 2]] *= in_hw[1]
    x[:, [1, 3]] *= in_hw[0]
    pred = yolo_nms.non_max_suppression(torch.from_numpy(x), conf, 0.7, None, False, max_det=300, nc=0)[0]
    pred[:, :4] = yolo_ops.scale_boxes(in_hw, pred[:, :4], orig_hw)
    return pred


class FakeYolo:
    """Stands in for a loaded YOLO model; `image` is the case id."""

    def __init__(self, key, store, names):
        self.key, self.store, self.names = key, store, names

    def __call__(self, image, verbose=False, conf=0.25):
        raw, geo, orig_hw = self.store[image][self.key]
        pred = ultra_detect(raw, (geo['inputHeight'], geo['inputWidth']), orig_hw, conf)
        orig = np.zeros((orig_hw[0], orig_hw[1], 3), dtype=np.uint8)
        return [Results(orig, path='', names=self.names, boxes=pred[:, :6])]


def flask_outcome(value):
    if isinstance(value, dict):
        return {'ok': True, 'result': json.loads(json.dumps(value))}
    resp, status = value if isinstance(value, tuple) else (value, value.status_code)
    return {'ok': False, 'status': status, 'body': resp.get_json()}


def main():
    app = load_app('srv_app_rect_fixtures')
    models = {key: TFLiteYolo(key) for key in YOLO_MODELS}
    images = {}
    for name in PHOTOS:
        with open(os.path.join(FIXTURES_DIR, name), 'rb') as fh:
            images[os.path.splitext(name)[0]] = cv2.cvtColor(app.prepare_inference_image(fh.read()), cv2.COLOR_BGR2RGB)
    base = images['dog_stray']
    for (w, h) in SYNTH_SIZES:
        images[f'syn_{w}x{h}'] = cv2.resize(base, (w, h), interpolation=cv2.INTER_AREA)

    store, geometry = {}, {}
    for cid, rgb in images.items():
        store[cid], geometry[cid] = {}, {}
        h, w = rgb.shape[:2]
        for key, model in models.items():
            raw, geo = model.raw(rgb)
            size = model.size
            # Cross-check against ultralytics' own LetterBox (what the server predictor runs).
            ref = LetterBox((size, size), auto=True, stride=32)(image=cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
            assert ref.shape[:2] == (geo['inputHeight'], geo['inputWidth']), (cid, key, ref.shape, geo)
            img, *_ = model.letterbox(rgb)
            assert np.array_equal(img, cv2.cvtColor(ref, cv2.COLOR_BGR2RGB)), (cid, key, 'letterbox pixels')
            store[cid][key] = (raw.astype(np.float32), geo, (h, w))
            geometry[cid][key] = {**geo, 'inputSize': size, 'preparedWidth': w, 'preparedHeight': h}

    app.prepare_inference_image = lambda b: b
    app.ensure_eye_disease_assets = lambda pet_type: None
    app.ensure_breed_assets = lambda: None
    names = {key: dict(enumerate(m.names[i] for i in range(len(m.names)))) for key, m in models.items()}
    app.cat_dog_detection_model = FakeYolo('cat_dog_detection', store, names['cat_dog_detection'])
    app.pet_breed_model = FakeYolo('pet_breed', store, names['pet_breed'])
    app.cat_eye_disease_model = FakeYolo('cat_eyes_disease', store, names['cat_eyes_disease'])
    app.dog_eye_disease_model = FakeYolo('dog_eyes_disease', store, names['dog_eyes_disease'])
    app.result_cache = app.ResultCache(0)

    cases = {}
    with app.app.app_context():
        for cid in store:
            exp = {}
            for pet in ('cat', 'dog'):
                exp[f'eye_{pet}'] = flask_outcome(app._compute_eye_disease(pet, cid))
                exp[f'breed_{pet}'] = flask_outcome(app._compute_breed(cid, pet, 'Breed'))
            exp['breed_any'] = flask_outcome(app._compute_breed(cid, None, 'Breed'))
            dets = {}
            for key, (raw, geo, orig_hw) in store[cid].items():
                for conf in ((0.15, 0.25) if key == 'pet_breed' else (0.25,)):
                    pred = ultra_detect(raw, (geo['inputHeight'], geo['inputWidth']), orig_hw, conf)
                    dets[f'{key}@{conf}'] = [[int(p[5]), float(p[4]), [float(v) for v in p[:4]]] for p in pred]
            cases[cid] = {
                'tensors': {key: {'geometry': geometry[cid][key], **sparse(raw)}
                            for key, (raw, geo, orig_hw) in store[cid].items()},
                'expected': exp,
                'detections': dets,
            }
    payload = {
        'names': {k: [m.names[i] for i in range(len(m.names))] for k, m in models.items()},
        'sizes': {k: m.size for k, m in models.items()},
        'cases': cases,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with gzip.open(OUT, 'wt', encoding='utf-8') as fh:
        json.dump(payload, fh, separators=(',', ':'))
    sigs = sorted({g['signature'] for c in geometry.values() for g in c.values()})
    print(f'wrote {OUT} ({os.path.getsize(OUT) // 1024} KB): {len(cases)} images, {len(sigs)} signatures: {sigs}')


if __name__ == '__main__':
    main()
