"""Shared paths, model specs and helpers for the mobile (on-device) export tools.

Everything here is used by export_all.py (model conversion + verification),
make_fixtures.py (self-test media) and make_expected.py (expected outputs).

Run all of these with a Python that has the ai-services requirements plus
ai-edge-litert / onnx2tf (see README.md). They never write into
ai-services/models: intermediate files go to mobile_export/build/.
"""
import hashlib
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
AI_DIR = os.path.dirname(HERE)                               # ai-services/
REPO_DIR = os.path.dirname(AI_DIR)
MODELS_DIR = os.path.join(AI_DIR, 'models')                  # source models (read-only)
BUILD_DIR = os.path.join(HERE, 'build')                      # scratch output (gitignored)
FRONTEND_DIR = os.path.join(REPO_DIR, 'frontend')
ASSETS_DIR = os.path.join(FRONTEND_DIR, 'assets', 'models')  # bundled app assets
FIXTURES_DIR = os.path.join(FRONTEND_DIR, 'src', 'ondevice', '__fixtures__')
DEMO_DIR = os.path.join(REPO_DIR, 'demo-assets')

YAMNET_HANDLE = 'https://tfhub.dev/google/yamnet/1'
TFHUB_CACHE_DIR = os.path.join(MODELS_DIR, 'tfhub_cache')

# YOLOv8 detectors: square input size = the training imgsz stored in the .pt
# (YOLO() keeps it in model.overrides, which is what app.py predicts with).
# `predict` mirrors the arguments app.py passes to model(...): ultralytics
# defaults (iou 0.7, max_det 300, class-aware NMS) plus conf where overridden.
YOLO_MODELS = {
    'cat_dog_detection': {'imgsz': 640, 'predict': {'conf': 0.25}},
    'pet_breed': {'imgsz': 640, 'predict': {'conf': 0.15}},          # BREED_CANDIDATE_CONF
    'dog_eyes_disease': {'imgsz': 640, 'predict': {'conf': 0.25}},
    'cat_eyes_disease': {'imgsz': 768, 'predict': {'conf': 0.25}},
}
YOLO_NMS_DEFAULTS = {'iou': 0.7, 'maxDet': 300, 'agnostic': False, 'maxNms': 30000, 'maxWh': 7680}
LETTERBOX_PAD = 114

# YAMNet framing (from the YAMNet params: 0.96 s patches, 0.48 s hop, 25 ms
# STFT window, 10 ms STFT hop): one fixed-size TFLite call per 0.48 s hop
# reproduces a full-length SavedModel run.
YAMNET_SAMPLE_RATE = 16000
YAMNET_WINDOW = 15600   # 0.975 s = patch window + STFT window - STFT hop
YAMNET_HOP = 7680       # 0.48 s


def ensure_dir(path):
    os.makedirs(path, exist_ok=True)
    return path


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def write_json(path, data, indent=1):
    ensure_dir(os.path.dirname(path))
    with open(path, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(data, fh, ensure_ascii=False, indent=indent)
        fh.write('\n')


def read_json(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)


def setup_env():
    """Environment for ultralytics/TF: no auto-installs, no telemetry, local config."""
    os.environ.setdefault('AI_WARMUP', '0')
    os.environ.setdefault('YOLO_AUTOINSTALL', 'False')
    os.environ.setdefault('YOLO_OFFLINE', 'True')
    os.environ.setdefault('YOLO_VERBOSE', 'False')
    os.environ.setdefault('YOLO_CONFIG_DIR', ensure_dir(os.path.join(BUILD_DIR, 'ultralytics_cfg')))
    os.environ.setdefault('TF_CPP_MIN_LOG_LEVEL', '2')
    os.environ.setdefault('TFHUB_CACHE_DIR', TFHUB_CACHE_DIR)


_APPS = {}


def load_app(module_name='srv_app'):
    """Import ai-services/app.py as an independent module instance.

    Each module_name gets its own globals (model slots, caches), so the
    reference "device" pipeline can patch one instance while another keeps the
    real server models. AI_WARMUP is forced off so nothing loads eagerly.
    """
    if module_name in _APPS:
        return _APPS[module_name]
    setup_env()
    os.environ['AI_WARMUP'] = '0'
    spec = importlib.util.spec_from_file_location(module_name, os.path.join(AI_DIR, 'app.py'))
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    _APPS[module_name] = module
    return module


def patch_keras_dense():
    """app.py's Keras compatibility shim (Dense ignores quantization_config)."""
    import keras
    orig = keras.layers.Dense.__init__
    if getattr(orig, '_mobile_export_patched', False):
        return

    def _init(self, *args, quantization_config=None, **kwargs):
        orig(self, *args, **kwargs)
    _init._mobile_export_patched = True
    keras.layers.Dense.__init__ = _init


def tflite_interpreter(path, threads=4, content=None):
    """Interpreter for a .tflite file, or for the flatbuffer bytes in `content`."""
    from ai_edge_litert.interpreter import Interpreter
    if content is not None:
        it = Interpreter(model_content=content, num_threads=threads)
    else:
        it = Interpreter(model_path=path, num_threads=threads)
    it.allocate_tensors()
    return it


def tflite_io(path, content=None):
    """Input/output tensor descriptions of a .tflite file (for models.json)."""
    it = tflite_interpreter(path, threads=1, content=content)
    ins = [{'index': i, 'name': d['name'], 'shape': d['shape'].tolist(), 'dtype': d['dtype'].__name__}
           for i, d in enumerate(it.get_input_details())]
    outs = [{'index': i, 'name': d['name'], 'shape': d['shape'].tolist(), 'dtype': d['dtype'].__name__}
            for i, d in enumerate(it.get_output_details())]
    try:
        ops = sorted({o['op_name'] for o in it._get_ops_details()})
    except Exception:  # private API; informational only
        ops = []
    return ins, outs, ops
