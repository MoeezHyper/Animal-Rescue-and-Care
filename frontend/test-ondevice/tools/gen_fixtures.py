"""Generate the parity fixtures used by test-ondevice/run.js.

The expected results come from ai-services/app.py itself: the module is
imported and its model globals are replaced by thin fakes that replay the
exported TFLite models (the same files the phone runs), so the JSON payloads,
error bodies and thresholds are the server's own. The JS side then receives
the identical raw tensors through a mocked native module and must reproduce
those payloads exactly. This is the legacy SQUARE letterbox path (single-shape
model files); the server's rect letterbox + multi-shape models are covered by
gen_rect_fixtures.py (fixtures/vision_rect.json.gz).

Run with the on-device tooling venv (needs ultralytics, torch, librosa,
tensorflow, flask, ai_edge_litert):

    <venv>/python.exe -I test-ondevice/tools/gen_fixtures.py [--models DIR]

Model files are taken from frontend/assets/models when present, otherwise
from --models / the ONDEVICE_SCRATCH export folder. Writes
test-ondevice/fixtures/vision.json.gz and audio.json.gz.
"""
import argparse
import base64
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.abspath(os.path.join(HERE, '..', '..'))
ROOT = os.path.abspath(os.path.join(FRONTEND, '..'))
AI_DIR = os.path.join(ROOT, 'ai-services')
OUT_DIR = os.path.join(FRONTEND, 'test-ondevice', 'fixtures')
ASSETS = os.path.join(FRONTEND, 'assets', 'models')

ap = argparse.ArgumentParser()
ap.add_argument('--scratch', default=os.environ.get('ONDEVICE_SCRATCH', ''),
                help='folder with the earlier TFLite exports (models/, audio/, images/)')
args = ap.parse_args()

import numpy as np  # noqa: E402
import cv2  # noqa: E402
import torch  # noqa: E402
from PIL import Image, ImageOps  # noqa: E402
from ultralytics import YOLO  # noqa: E402,F401  (loads torchvision like the real predictor)
from ultralytics.engine.results import Results  # noqa: E402
from ultralytics.utils import nms as yolo_nms  # noqa: E402
from ultralytics.utils import ops as yolo_ops  # noqa: E402
from ai_edge_litert.interpreter import Interpreter  # noqa: E402

sys.path.insert(0, AI_DIR)
import app  # noqa: E402  (ai-services/app.py)

SCRATCH = args.scratch


def model_path(asset_name, scratch_rel):
    p = os.path.join(ASSETS, asset_name)
    if os.path.exists(p):
        return p
    p = os.path.join(SCRATCH, scratch_rel)
    if os.path.exists(p):
        return p
    raise SystemExit(f'Model not found: {asset_name} (assets) or {scratch_rel} (scratch)')


YOLO_MODELS = {
    # key: (asset file, scratch file, input size, names)
    'cat_dog_detection': ('cat_dog_detection.tflite', 'models/cat_dog_detection_saved_model/cat_dog_detection_float16.tflite', 640,
                          {0: 'Cat', 1: 'Dog'}),
    'pet_breed': ('pet_breed.tflite', 'models/pet_breed_saved_model/pet_breed_float16.tflite', 640,
                  dict(enumerate(app.PET_BREED_CLASSES))),
    'cat_eyes_disease': ('cat_eyes_disease.tflite', 'models/cat_eyes_disease_saved_model/cat_eyes_disease_float16.tflite', 768,
                         dict(enumerate(app.CAT_EYE_DISEASE_CLASSES))),
    'dog_eyes_disease': ('dog_eyes_disease.tflite', 'models/dog_eyes_disease_saved_model/dog_eyes_disease_float16.tflite', 640,
                         dict(enumerate(app.DOG_EYE_DISEASE_CLASSES))),
}


def b64f32(arr):
    return base64.b64encode(np.ascontiguousarray(arr, dtype=np.float32).tobytes()).decode('ascii')


def interp(path):
    """Interpreter of the SQUARE shape: multi-shape files (one signature per letterbox
    shape) are opened through their first (square) signature's single-subgraph view."""
    sys.path.insert(0, os.path.join(AI_DIR, 'mobile_export'))
    from yolo_shapes import signature_subgraphs, single_signature_view
    with open(path, 'rb') as fh:
        data = fh.read()
    sigs = list(signature_subgraphs(data))
    it = Interpreter(model_content=single_signature_view(data, sigs[0]) if len(sigs) > 1 else data, num_threads=4)
    it.allocate_tensors()
    return it


# ─── Vision ──────────────────────────────────────────────────────────────────
def letterbox(rgb, size):
    """Centred square letterbox, pad 114 (ultralytics LetterBox(auto=False))."""
    h, w = rgb.shape[:2]
    r = min(size / h, size / w)
    nw, nh = round(w * r), round(h * r)
    if (nw, nh) != (w, h):
        rgb = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_LINEAR)
    dw, dh = (size - nw) / 2, (size - nh) / 2
    top, bottom = round(dh - 0.1), round(dh + 0.1)
    left, right = round(dw - 0.1), round(dw + 0.1)
    rgb = cv2.copyMakeBorder(rgb, top, bottom, left, right, cv2.BORDER_CONSTANT, value=(114, 114, 114))
    return rgb, {'ratio': r, 'padX': left, 'padY': top, 'width': w, 'height': h}


def run_yolo(it, rgb, size):
    img, lb = letterbox(rgb, size)
    it.set_tensor(it.get_input_details()[0]['index'], (img[None].astype(np.float32) / 255.0))
    it.invoke()
    out = it.get_tensor(it.get_output_details()[0]['index']).astype(np.float32)
    return out, lb


def sparse(raw, keep_above=0.1):
    """Columns whose best class score could pass any threshold used (>= 0.15)."""
    c, n = raw.shape[1], raw.shape[2]
    cols = np.flatnonzero(raw[0, 4:, :].max(0) > keep_above)
    return {'shape': [1, c, n], 'anchors': cols.tolist(), 'values': b64f32(raw[0][:, cols].T.reshape(-1))}


def ultra_detect(raw, size, lb, conf):
    """What app.py reads from results[0].boxes: ultralytics NMS + scale_boxes."""
    x = raw.copy()
    x[:, [0, 2]] *= size
    x[:, [1, 3]] *= size
    pred = yolo_nms.non_max_suppression(torch.from_numpy(x), conf, 0.7, None, False, max_det=300, nc=0)[0]
    pred[:, :4] = yolo_ops.scale_boxes((size, size), pred[:, :4], (lb['height'], lb['width']),
                                       ratio_pad=((lb['ratio'], lb['ratio']), (lb['padX'], lb['padY'])))
    return pred


class FakeYolo:
    """Stands in for a loaded YOLO model; `image` is the fixture id."""

    def __init__(self, key, store):
        self.key = key
        self.store = store
        self.size = YOLO_MODELS[key][2]
        self.names = YOLO_MODELS[key][3]

    def __call__(self, image, verbose=False, conf=0.25):
        raw, lb = self.store[image][self.key]
        pred = ultra_detect(raw, self.size, lb, conf)
        orig = np.zeros((lb['height'], lb['width'], 3), dtype=np.uint8)
        return [Results(orig, path='', names=self.names, boxes=pred[:, :6])]


def flask_outcome(value):
    if isinstance(value, dict):
        return {'ok': True, 'result': json.loads(json.dumps(value))}
    resp, status = value if isinstance(value, tuple) else (value, value.status_code)
    return {'ok': False, 'status': status, 'body': resp.get_json()}


def synth_raw(key, anchors):
    """Hand-made raw output: anchors = [(cx, cy, w, h, {cls: score})] (normalised xywh)."""
    nc = len(YOLO_MODELS[key][3])
    n = 12096 if YOLO_MODELS[key][2] == 768 else 8400
    raw = np.zeros((1, 4 + nc, n), dtype=np.float32)
    for i, (cx, cy, w, h, scores) in enumerate(anchors):
        a = 100 + i * 37
        raw[0, :4, a] = [cx, cy, w, h]
        for cls, s in scores.items():
            raw[0, 4 + cls, a] = s
    return raw


def gen_vision():
    images_dir = os.path.join(SCRATCH, 'images')
    real = {
        'stray_dog': os.path.join(ROOT, 'demo-assets', 'stray-dog.jpg'),
        'cat03': os.path.join(images_dir, 'Cat03.jpg'),
        'kitty': os.path.join(images_dir, 'Kittyply_edit1.jpg'),
    }
    interps = {k: interp(model_path(v[0], v[1])) for k, v in YOLO_MODELS.items()}
    store = {}
    cases = {}

    def add_real(case_id, rgb):
        store[case_id] = {}
        for key, (_, _, size, _) in YOLO_MODELS.items():
            store[case_id][key] = run_yolo(interps[key], rgb, size)

    for cid, path in real.items():
        if not os.path.exists(path):
            print('skip missing image', path)
            continue
        add_real(cid, np.array(ImageOps.exif_transpose(Image.open(path)).convert('RGB')))
    rng = np.random.default_rng(7)
    add_real('noise', rng.integers(0, 256, (480, 720, 3), dtype=np.uint8))
    add_real('grey', np.full((500, 400, 3), 128, dtype=np.uint8))

    # Synthetic tensors that drive every branch of the breed / eye logic.
    lb = {'ratio': 0.8, 'padX': 0, 'padY': 80, 'width': 800, 'height': 600}
    B = {n: i for i, n in enumerate(app.PET_BREED_CLASSES)}
    dog_gate = [(0.5, 0.5, 0.6, 0.6, {1: 0.9})]
    cat_gate = [(0.5, 0.5, 0.6, 0.6, {0: 0.8})]
    weak_gate = [(0.5, 0.5, 0.6, 0.6, {1: 0.3})]
    synth = {
        'syn_mixed': (dog_gate, [(0.5, 0.5, 0.5, 0.6, {B['dog_beagle']: 0.45}),
                                 (0.51, 0.5, 0.5, 0.58, {B['dog_pug']: 0.35}),
                                 (0.2, 0.2, 0.1, 0.1, {B['dog_shiba']: 0.3})]),
        'syn_mixed_two_dogs': (dog_gate, [(0.25, 0.5, 0.3, 0.6, {B['dog_beagle']: 0.55}),
                                          (0.75, 0.5, 0.3, 0.6, {B['dog_pug']: 0.4})]),
        'syn_low_conf': (dog_gate, [(0.5, 0.5, 0.5, 0.6, {B['dog_beagle']: 0.4004999})]),
        'syn_tie_round': (dog_gate, [(0.5, 0.5, 0.5, 0.6, {B['dog_pug']: 0.44445})]),
        'syn_cat_breeds': (cat_gate, [(0.5, 0.5, 0.5, 0.6, {B['cat_persian']: 0.7}),
                                      (0.5, 0.5, 0.52, 0.6, {B['korat-cat']: 0.3})]),
        'syn_strong_other': (cat_gate, [(0.5, 0.5, 0.5, 0.6, {B['dog_pug']: 0.5}),
                                        (0.3, 0.3, 0.2, 0.2, {B['cat_persian']: 0.3})]),
        'syn_no_pet': (weak_gate, [(0.5, 0.5, 0.5, 0.6, {B['siberian-husky']: 0.5})]),
        'syn_no_pet_strong_breed': (weak_gate, [(0.5, 0.5, 0.5, 0.6, {B['siberian-husky']: 0.75})]),
        'syn_empty': (dog_gate, []),
        'syn_nms_same_class': (dog_gate, [(0.5, 0.5, 0.5, 0.6, {B['dog_shiba']: 0.8}),
                                          (0.505, 0.5, 0.5, 0.6, {B['dog_shiba']: 0.7}),
                                          (0.5, 0.5, 0.5, 0.6, {B['dog_shiba']: 0.2, B['dog_pug']: 0.1})]),
    }
    for cid, (gate, breed) in synth.items():
        store[cid] = {
            'cat_dog_detection': (synth_raw('cat_dog_detection', gate), lb),
            'pet_breed': (synth_raw('pet_breed', breed), lb),
            'cat_eyes_disease': (synth_raw('cat_eyes_disease', [(0.4, 0.4, 0.2, 0.2, {2: 0.3}),
                                                                (0.6, 0.6, 0.2, 0.2, {4: 0.5}),
                                                                (0.61, 0.6, 0.2, 0.2, {4: 0.45})]), lb),
            'dog_eyes_disease': (synth_raw('dog_eyes_disease', [(0.4, 0.4, 0.2, 0.2, {1: 0.7}),
                                                                (0.7, 0.7, 0.1, 0.1, {3: 0.35})]), lb),
        }
    store['syn_eye_low'] = dict(store['syn_mixed'])
    store['syn_eye_low']['cat_eyes_disease'] = (synth_raw('cat_eyes_disease', [(0.4, 0.4, 0.2, 0.2, {2: 0.3})]), lb)
    store['syn_eye_low']['dog_eyes_disease'] = (synth_raw('dog_eyes_disease', [(0.4, 0.4, 0.2, 0.2, {1: 0.26})]), lb)
    store['syn_eye_low']['cat_dog_detection'] = (synth_raw('cat_dog_detection', [(0.5, 0.5, 0.6, 0.6, {0: 0.55, 1: 0.5})]), lb)

    # Dense random tensor: hundreds of overlapping candidates for NMS parity.
    dense = np.zeros((1, 27, 8400), dtype=np.float32)
    m = 600
    idx = rng.choice(8400, m, replace=False)
    dense[0, 0, idx] = rng.uniform(0.2, 0.8, m)
    dense[0, 1, idx] = rng.uniform(0.2, 0.8, m)
    dense[0, 2, idx] = rng.uniform(0.05, 0.5, m)
    dense[0, 3, idx] = rng.uniform(0.05, 0.5, m)
    dense[0, 4:, idx] = (rng.uniform(0, 0.6, (23, m)) ** 2).T
    nms_cases = []
    for conf in (0.15, 0.25):
        pred = ultra_detect(dense, 640, lb, conf)
        nms_cases.append({'conf': conf, 'expected': [[int(p[5]), float(p[4]), [float(v) for v in p[:4]]] for p in pred]})

    # Patch app.py: models -> fakes, image decoding -> identity on the fixture id.
    app.prepare_inference_image = lambda b: b
    app.ensure_eye_disease_assets = lambda pet_type: None
    app.ensure_breed_assets = lambda: None
    app.cat_dog_detection_model = FakeYolo('cat_dog_detection', store)
    app.pet_breed_model = FakeYolo('pet_breed', store)
    app.cat_eye_disease_model = FakeYolo('cat_eyes_disease', store)
    app.dog_eye_disease_model = FakeYolo('dog_eyes_disease', store)

    with app.app.app_context():
        for cid in store:
            exp = {}
            for pet in ('cat', 'dog'):
                exp[f'eye_{pet}'] = flask_outcome(app._compute_eye_disease(pet, cid))
                exp[f'breed_{pet}'] = flask_outcome(app._compute_breed(cid, pet, 'Breed'))
            exp['breed_any'] = flask_outcome(app._compute_breed(cid, None, 'Breed'))
            dets = {}
            for key, (raw, lbx) in store[cid].items():
                size = YOLO_MODELS[key][2]
                for conf in ((0.15, 0.25) if key == 'pet_breed' else (0.25,)):
                    pred = ultra_detect(raw, size, lbx, conf)
                    dets[f'{key}@{conf}'] = [[int(p[5]), float(p[4]), [float(v) for v in p[:4]]] for p in pred]
            cases[cid] = {
                'tensors': {key: {'letterbox': lbx, **sparse(raw)} for key, (raw, lbx) in store[cid].items()},
                'expected': exp,
                'detections': dets,
            }
    names = {k: [v[3][i] for i in range(len(v[3]))] for k, v in YOLO_MODELS.items()}
    sizes = {k: v[2] for k, v in YOLO_MODELS.items()}
    return {'names': names, 'sizes': sizes, 'cases': cases,
            'dense': {'letterbox': lb, **sparse(dense, 0.0), 'cases': nms_cases}}


# ─── Audio ───────────────────────────────────────────────────────────────────
def gen_audio():
    import librosa
    import joblib

    yam = interp(model_path('yamnet.tflite', 'audio/yamnet_15600_fp16.tflite'))
    head = interp(model_path('audio_head.tflite', 'audio/audio_head_fp16.tflite'))
    emb_index = [d['index'] for d in yam.get_output_details() if d['shape'][-1] == 1024][0]
    rfs = {p: joblib.load(os.path.join(AI_DIR, 'models', f'{p}_emotion_model.pkl')) for p in ('cat', 'dog')}

    def windows(w):
        n, win, hop = len(w), 15600, 7680
        pad = win - n if n < win else (hop - (n - win) % hop) % hop
        w = np.pad(w, (0, pad))
        return [w[s:s + win] for s in range(0, len(w) - win + 1, hop)]

    def fingerprint(win):
        return [float(np.sum(win, dtype=np.float64)), float(np.sum(win.astype(np.float64) ** 2)),
                [float(win[i]) for i in (0, 1000, 7800, 15599)]]

    calls = []  # every YAMNet window the server ran: fingerprint + embedding

    class FakeEmbeddings:
        def __init__(self, rows):
            self.rows = rows

        def numpy(self):
            return self.rows

    def fake_yamnet(tensor):
        w = np.asarray(tensor.numpy(), dtype=np.float32)
        rows = []
        for win in windows(w):
            yam.set_tensor(yam.get_input_details()[0]['index'], win.astype(np.float32))
            yam.invoke()
            emb = yam.get_tensor(emb_index)[0].astype(np.float32)
            rows.append(emb)
            calls.append({'fp': fingerprint(win), 'emb': b64f32(emb)})
        return None, FakeEmbeddings(np.stack(rows)), None

    head_calls = []
    forced = {'probs': None}

    class FakeHead:
        def __call__(self, x, training=False):
            feat = np.asarray(x.numpy(), dtype=np.float32)
            if forced['probs'] is not None:
                probs = np.array([forced['probs']], dtype=np.float32)
            else:
                head.set_tensor(head.get_input_details()[0]['index'], feat)
                head.invoke()
                probs = head.get_tensor(head.get_output_details()[0]['index']).astype(np.float32)
            head_calls.append({'input': b64f32(feat[0]), 'probs': [float(v) for v in probs[0]]})
            return probs

    sr = 16000
    rng = np.random.default_rng(11)
    clips = {}
    meow = os.path.join(SCRATCH, 'audio', 'Meow.ogg')
    if os.path.exists(meow):
        clips['meow'] = librosa.load(meow, sr=sr, mono=True)[0]

    def tone(seconds, f0, lead=0.0, tail=0.0, amp=0.4, noise=0.02, gate_hz=3):
        n = int(sr * seconds)
        t = np.arange(n) / sr
        body = amp * np.sin(2 * np.pi * f0 * t) * (np.sin(2 * np.pi * gate_hz * t) > 0) + noise * rng.standard_normal(n)
        return np.concatenate([np.zeros(int(sr * lead)), body, np.zeros(int(sr * tail))]).astype(np.float32)

    clips['bark_like_2s'] = tone(1.4, 620, lead=0.35, tail=0.25)
    clips['whine_3_4s'] = tone(3.0, 900, lead=0.2, tail=0.2, amp=0.15, gate_hz=1)
    clips['quiet_tail_1_2s'] = np.concatenate([tone(0.6, 400), 0.003 * rng.standard_normal(int(sr * 0.6))]).astype(np.float32)
    clips['zeros_1s'] = np.zeros(sr, dtype=np.float32)
    clips['too_short'] = tone(0.3, 500)
    clips['loud_clip'] = np.clip(tone(1.0, 300, amp=3.0), -2, 2).astype(np.float32)

    app.ensure_emotion_assets = lambda pet_type: None
    app.yamnet_model = fake_yamnet
    app.audio_classifier_model = FakeHead()
    app.cat_rf_model = rfs['cat']
    app.dog_rf_model = rfs['dog']
    out = {'clips': {}, 'rf': {}}
    # Direct RandomForest check: embedding-like vectors (incl. real ones) vs sklearn.
    for pet, rf in rfs.items():
        X = np.abs(rng.normal(0, 0.3, (40, 1024))).astype(np.float32)
        out['rf'][pet] = {'X': b64f32(X), 'proba': rf.predict_proba(X).tolist(),
                          'classes': [str(c) for c in rf.classes_]}
    with app.app.app_context():
        for cid, w in clips.items():
            w = w.astype(np.float32)
            app.preprocess_audio_for_yamnet = (lambda wav: (lambda b, f: app_check(wav)))(w)
            entry = {'waveform': b64f32(w), 'runs': {}}
            # Reference arrays for the numeric checks (librosa / numpy).
            trimmed, idx = librosa.effects.trim(w, top_db=30)
            entry['trim'] = [int(idx[0]), int(idx[1])]
            entry['rms'] = b64f32(app.colab_preprocess_audio(w))
            entry['cat'] = b64f32(app.preprocess_audio_for_cat_emotion(w))
            if w.size:
                entry['dog'] = b64f32(app.preprocess_audio_for_dog_emotion(w))
            # 'real' uses the exported species head; the forced modes pin the
            # gate (cat/dog/none probabilities) so both emotion forests run.
            for mode, probs in (('real', None), ('force_cat', [0.9, 0.05, 0.05]), ('force_dog', [0.1, 0.8, 0.1]),
                                ('force_none', [0.2, 0.3, 0.5])):
                forced['probs'] = probs
                for pet in ('cat', 'dog'):
                    calls.clear()
                    head_calls.clear()
                    outcome = flask_outcome(app._compute_emotion(pet, b'x', 'clip.wav'))
                    entry['runs'][f'{mode}:{pet}'] = {
                        'expected': outcome,
                        'yamnet': list(calls),
                        'head': list(head_calls),
                    }
            out['clips'][cid] = entry
    return out


def app_check(wav):
    """preprocess_audio_for_yamnet()'s checks, applied to an already-decoded clip."""
    if wav.size == 0:
        raise ValueError('Audio file is empty or unreadable.')
    if wav.size < app.TARGET_SAMPLE_RATE * app.MIN_AUDIO_SECONDS:
        raise ValueError(
            f'Audio is too short ({wav.size / app.TARGET_SAMPLE_RATE:.2f}s). '
            f'Please record at least {app.MIN_AUDIO_SECONDS:g} seconds of your pet.'
        )
    return wav


def write(name, obj):
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, name)
    with gzip.open(path, 'wt', encoding='utf-8') as fh:
        json.dump(obj, fh, separators=(',', ':'))
    print('wrote', path, os.path.getsize(path) // 1024, 'KB')


if __name__ == '__main__':
    write('vision.json.gz', gen_vision())
    write('audio.json.gz', gen_audio())
