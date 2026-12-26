"""Animal Rescue AI Services (Flask).

Endpoints: /health, /predict/emotion[/cat|/dog], /predict/eye-disease/<cat|dog>,
/predict/breed[/cat|/dog], /ocr/extract. Every error is JSON shaped
{error, message, details, code, ...}; the Node backend relies on these fields.

Models are loaded lazily on first use (once per process, per-model locks), so
importing this module is cheap enough for gunicorn workers (`gunicorn app:app`).
A background warm-up (AI_WARMUP=0 disables) loads and exercises every model at
startup without blocking /health, which reports its progress. Successful
predictions are kept in an in-process LRU (AI_RESULT_CACHE_SIZE, default 128)
keyed by endpoint + SHA-256 of the upload; responses carry X-Cache: HIT|MISS.
"""
import datetime
import hashlib
import json
import logging
import os
import re
import subprocess
import tempfile
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from io import BytesIO
from threading import Lock, Thread

# ─── Logging ─────────────────────────────────────────────────────────────────
# Configured before the heavy imports so our handler/format wins.
logging.basicConfig(
    level=os.environ.get('LOG_LEVEL', 'INFO').upper(),
    format='%(asctime)s %(levelname)s [%(name)s] %(message)s',
)
log = logging.getLogger('ai-services')

# ── Load .env and apply TFHUB_CACHE_DIR BEFORE importing tensorflow_hub ───────
# TFHub reads the cache directory at import time; setting the var after import
# has no effect and leads to stale/corrupt Temp-folder cache being used.
from dotenv import load_dotenv
APP_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(APP_DIR, '.env'))

_tfhub_cache = os.environ.get('TFHUB_CACHE_DIR')
if _tfhub_cache:
    # Relative paths are resolved against this file's folder, not the CWD, so
    # gunicorn/launchers started elsewhere still share the same cache.
    _tfhub_cache = os.path.abspath(os.path.join(APP_DIR, _tfhub_cache))
    os.makedirs(_tfhub_cache, exist_ok=True)
    os.environ['TFHUB_CACHE_DIR'] = _tfhub_cache
    log.info('TFHub cache directory set to: %s', _tfhub_cache)
# ─────────────────────────────────────────────────────────────────────────────

import joblib
import librosa
import cv2
import numpy as np
import soundfile as sf
import tensorflow as tf
import tensorflow_hub as hub
from flask import Flask, request, jsonify
from flask_cors import CORS
from PIL import Image, ImageOps
from ultralytics import YOLO
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

try:
    import imageio_ffmpeg
except Exception:
    imageio_ffmpeg = None


def _env_int(name, default):
    return int(os.environ.get(name, default))


def _env_float(name, default):
    return float(os.environ.get(name, default))


# ─── Configuration (all env-overridable) ─────────────────────────────────────
# Upload / inference limits
MAX_UPLOAD_MB = _env_int('MAX_UPLOAD_MB', 20)
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
INFERENCE_TIMEOUT_SECONDS = _env_int('INFERENCE_TIMEOUT_SECONDS', 20)
INFERENCE_WORKERS = _env_int('INFERENCE_WORKERS', 4)
IMAGE_MAX_DIM = _env_int('IMAGE_MAX_DIM', 640)
# Images whose header declares more pixels than this are rejected before decoding
# (a tiny solid-colour PNG can declare 30000x30000 and expand to >2 GB of RAM).
MAX_IMAGE_PIXELS = _env_int('MAX_IMAGE_PIXELS', 100_000_000)
# JPEGs above this many pixels are decoded at reduced scale (libjpeg DCT scaling).
# Ordinary phone photos (12 MP) stay below it and decode exactly as before.
DRAFT_DECODE_MIN_PIXELS = _env_int('DRAFT_DECODE_MIN_PIXELS', 24_000_000)
# In-process LRU cache of successful prediction payloads (0 disables).
RESULT_CACHE_SIZE = _env_int('AI_RESULT_CACHE_SIZE', 128)
# Load + exercise every model in a background thread at startup (0 disables).
WARMUP_ENABLED = os.environ.get('AI_WARMUP', '1').strip().lower() not in ('0', 'false', 'no', 'off', '')
# Audio longer than this is truncated at decode time (keeps YAMNet latency bounded);
# shorter than MIN_AUDIO_SECONDS is rejected as too short to classify.
MAX_AUDIO_SECONDS = _env_float('MAX_AUDIO_SECONDS', 30)
MIN_AUDIO_SECONDS = _env_float('MIN_AUDIO_SECONDS', 0.5)
FFMPEG_TIMEOUT_SECONDS = _env_int('FFMPEG_TIMEOUT_SECONDS', 60)

# OCR (images via RapidOCR; PDFs via text layer or rendered pages)
OCR_MAX_DIM = _env_int('OCR_MAX_DIM', 2400)
OCR_MIN_DIM = _env_int('OCR_MIN_DIM', 2000)
OCR_PDF_DPI = _env_int('OCR_PDF_DPI', 200)
OCR_MAX_PAGES = _env_int('OCR_MAX_PAGES', 10)
OCR_TIMEOUT_SECONDS = _env_int('OCR_TIMEOUT_SECONDS', 90)
OCR_MIN_SCORE = _env_float('OCR_MIN_SCORE', 0.5)

# Model files
MODELS_DIR = os.path.abspath(os.path.join(APP_DIR, os.environ.get('AI_MODELS_DIR', 'models')))
CAT_MODEL_PATH = os.path.join(MODELS_DIR, 'cat_emotion_model.pkl')
DOG_MODEL_PATH = os.path.join(MODELS_DIR, 'dog_emotion_model.pkl')
AUDIO_CLASSIFIER_PATH = os.path.join(MODELS_DIR, 'audio_classifier.keras')
LABELS_JSON_PATH = os.path.join(MODELS_DIR, 'labels.json')
CAT_EYE_DISEASE_MODEL_PATH = os.path.join(MODELS_DIR, 'cat_eyes_disease.pt')
DOG_EYE_DISEASE_MODEL_PATH = os.path.join(MODELS_DIR, 'dog_eyes_disease.pt')
CAT_DOG_DETECTION_MODEL_PATH = os.path.join(MODELS_DIR, 'cat_dog_detection.pt')
PET_BREED_MODEL_PATH = os.path.join(MODELS_DIR, 'pet_breed.pt')
YAMNET_HANDLE = os.environ.get('YAMNET_HANDLE', 'https://tfhub.dev/google/yamnet/1')

# Detection thresholds
BREED_CONFIDENCE_THRESHOLD = _env_float('BREED_CONFIDENCE_THRESHOLD', 0.50)
# YOLO candidate threshold for breed boxes: lower than the default (0.25) so a
# secondary breed on the same animal survives and can drive the mixed-breed flag.
BREED_CANDIDATE_CONF = _env_float('BREED_CANDIDATE_CONF', 0.15)
# Mixed-breed heuristic: top breed is not dominant and a different breed of the
# same species is detected on (roughly) the same animal.
MIXED_BREED_TOP1_MAX = _env_float('MIXED_BREED_TOP1_MAX', 0.60)
MIXED_BREED_TOP2_MIN = _env_float('MIXED_BREED_TOP2_MIN', 0.25)
MIXED_BREED_IOU_MIN = _env_float('MIXED_BREED_IOU_MIN', 0.50)
# Eye-disease detections below this are not reported as a diagnosis.
EYE_DISEASE_CONFIDENCE_THRESHOLD = _env_float('EYE_DISEASE_CONFIDENCE_THRESHOLD', 0.40)
# Cat/dog species gate threshold for image endpoints.
SPECIES_GATE_THRESHOLD = _env_float('SPECIES_GATE_THRESHOLD', 0.40)

# Fixed model metadata (must match training; not configurable)
CAT_EYE_DISEASE_CLASSES = ['Cataracts', 'Conjunctivitis', 'Corneal_Ulcer', 'Glaucoma', 'Healthy', 'Uveitis']
DOG_EYE_DISEASE_CLASSES = ['cataract', 'cherry eye', 'conjunctivitis', 'glaucoma', 'iris atrophy']
PET_BREED_CLASSES = [
    'cat_bengal', 'cat_burmese', 'cat_dragon_li', 'cat_khao_manee', 'cat_persian',
    'cat_russian_blue', 'cat_scottish_fold', 'cat_siamese', 'cat_singapura',
    'dog_beagle', 'dog_chihuahua', 'dog_german_shepherd', 'dog_labrador_retriever',
    'dog_phu_quoc_ridgeback', 'dog_pomeranian', 'dog_pug', 'dog_rottweiler',
    'dog_sheltie', 'dog_shiba', 'dog_shih_tzu', 'dog_thai_bangkaew',
    'korat-cat', 'siberian-husky',
]
CAT_BREED_CLASSES = [c for c in PET_BREED_CLASSES if c.startswith('cat_') or c.endswith('-cat')]
DOG_BREED_CLASSES = [c for c in PET_BREED_CLASSES if c.startswith('dog_') or c.endswith('-husky')]
TARGET_SAMPLE_RATE = 16000
TARGET_DURATION_SECONDS = 3
TARGET_SAMPLES = TARGET_SAMPLE_RATE * TARGET_DURATION_SECONDS
CAT_LABEL_BY_INDEX = {
    0: 'Angry',
    1: 'Defense',
    2: 'Distressed',
    3: 'Fighting',
    4: 'Happy',
}
DOG_LABEL_BY_INDEX = {
    0: 'Angry',
    1: 'Calm',
    2: 'Distressed',
    3: 'Neutral',
}
EMOTION_LABELS_BY_PET = {
    'cat': list(CAT_LABEL_BY_INDEX.values()),
    'dog': list(DOG_LABEL_BY_INDEX.values()),
}

# Load classifier labels from labels.json; order must match Colab training exactly.
try:
    with open(LABELS_JSON_PATH) as _lf:
        _raw_labels = json.load(_lf)
    if isinstance(_raw_labels, list):
        AUDIO_CLASSIFIER_LABELS = {i: lbl for i, lbl in enumerate(_raw_labels)}
    elif isinstance(_raw_labels, dict):
        AUDIO_CLASSIFIER_LABELS = {int(k): v for k, v in _raw_labels.items()}
    else:
        raise ValueError('Unexpected labels.json format.')
    log.info('Loaded classifier labels from labels.json: %s', AUDIO_CLASSIFIER_LABELS)
except FileNotFoundError:
    AUDIO_CLASSIFIER_LABELS = {0: 'cat', 1: 'dog', 2: 'none'}
    log.warning('models/labels.json not found - using hardcoded label order.')
except Exception as _lbl_err:
    AUDIO_CLASSIFIER_LABELS = {0: 'cat', 1: 'dog', 2: 'none'}
    log.warning('Failed to load labels.json (%s) - using hardcoded fallback.', _lbl_err)

# Keras compat: Dense layers saved with Keras >= 3.1 include a 'quantization_config'
# field that older TF 2.16 Keras 3 doesn't recognise. Patch __init__ to accept and
# discard that kwarg so model loading succeeds without touching any internal paths.
try:
    _orig_dense_init = tf.keras.layers.Dense.__init__

    def _compat_dense_init(self, *args, quantization_config=None, **kwargs):
        _orig_dense_init(self, *args, **kwargs)

    tf.keras.layers.Dense.__init__ = _compat_dense_init
    log.info('Keras Dense compatibility patch applied (quantization_config ignored).')
except Exception as _patch_err:
    log.info('Dense patch skipped (%s).', _patch_err)


# ─── App + shared state ──────────────────────────────────────────────────────
app = Flask(__name__)
CORS(app)
# Werkzeug rejects bodies over this with RequestEntityTooLarge (handled below).
app.config['MAX_CONTENT_LENGTH'] = MAX_UPLOAD_BYTES

cat_rf_model = None
dog_rf_model = None
yamnet_model = None
audio_classifier_model = None
cat_eye_disease_model = None
dog_eye_disease_model = None
cat_dog_detection_model = None
pet_breed_model = None
ocr_engine = None
# Per-model load errors so one missing/broken model never blocks unrelated ones.
# Mutated by request threads and the warm-up thread, so always go through
# _set_load_error/_clear_load_error and read it via load_errors_snapshot().
model_load_errors = {}
_load_errors_lock = Lock()


class _KeyedLocks:
    """One Lock per model key, created on demand.

    Loading and inference are serialised *per model* rather than globally:
    YOLO predictors and the RapidOCR engine are not thread-safe, but a slow OCR
    job must not make an unrelated breed request wait (and hit its timeout).
    """

    def __init__(self):
        self._guard = Lock()
        self._locks = {}

    def __call__(self, key):
        with self._guard:
            lock = self._locks.get(key)
            if lock is None:
                lock = self._locks[key] = Lock()
            return lock


load_lock = _KeyedLocks()
inference_lock = _KeyedLocks()
# PyMuPDF is not thread-safe: every fitz call goes through this lock.
_pdf_lock = Lock()
# Long-lived pool for timeout-bounded inference. A per-call `with ThreadPoolExecutor`
# would block on __exit__ until the worker finished, making the timeout useless.
# Note: Python cannot kill a running thread; a timed-out job keeps running in the
# background (holding its model's lock) but the HTTP request returns 504.
# Threads are started lazily on first submit, so this is fork-safe for gunicorn.
_inference_executor = ThreadPoolExecutor(max_workers=INFERENCE_WORKERS, thread_name_prefix='inference')


class ResultCache:
    """Thread-safe bounded LRU of successful JSON payloads.

    Keyed by endpoint/species + SHA-256 of the uploaded bytes, so re-submitting
    the same file returns instantly. Only successful (HTTP 200) payloads are
    stored; errors, mismatches and timeouts are never cached.
    """

    def __init__(self, max_size):
        self.max_size = max(0, int(max_size))
        self._data = OrderedDict()
        self._lock = Lock()
        self.hits = 0
        self.misses = 0

    @staticmethod
    def make_key(scope, data):
        return f'{scope}:{hashlib.sha256(data).hexdigest()}'

    def get(self, key):
        if not self.max_size:
            return None
        with self._lock:
            value = self._data.get(key)
            if value is None:
                self.misses += 1
                return None
            self._data.move_to_end(key)
            self.hits += 1
            return value

    def put(self, key, value):
        if not self.max_size:
            return
        # Stored as serialised JSON so a cached entry can never be mutated by a caller.
        frozen = json.dumps(value)
        with self._lock:
            self._data[key] = frozen
            self._data.move_to_end(key)
            while len(self._data) > self.max_size:
                self._data.popitem(last=False)

    def stats(self):
        with self._lock:
            return {'entries': len(self._data), 'max_entries': self.max_size,
                    'hits': self.hits, 'misses': self.misses}


result_cache = ResultCache(RESULT_CACHE_SIZE)


# ─── Error helpers ───────────────────────────────────────────────────────────
def error_payload(error, message, details=None, code=None, extra=None):
    """The shared error body: {error, message, details, code, **extra}."""
    payload = {
        'error': error,
        'message': message,
        'details': details,
        'code': code,
    }
    if extra:
        payload.update(extra)
    return payload


def error_response(error, message, status, details=None, code=None, extra=None):
    return jsonify(error_payload(error, message, details=details, code=code, extra=extra)), status


def too_large_response(subject='Upload'):
    return error_response(
        error='upload_too_large',
        message=f'{subject} exceeds {MAX_UPLOAD_MB} MB limit.',
        status=413,
        code='UPLOAD_TOO_LARGE',
    )


def internal_error_response(tag, message):
    """Log the active exception with its traceback; never send exception text to the client."""
    log.exception('[%s] %s', tag, message)
    return error_response('inference_failed', message, 500, code='INFERENCE_FAILED')


def model_unavailable_response(message, *model_keys):
    """500 for a model that failed to load. Raw load errors stay in logs and /health."""
    errors = load_errors_snapshot()
    failed = [key for key in model_keys if key in errors]
    details = f"Failed to load: {', '.join(failed)}. See /health." if failed else None
    return error_response('model_unavailable', message, 500, details=details, code='MODEL_UNAVAILABLE')


def json_ok(payload, cache_status=None):
    """200 JSON response; X-Cache (HIT/MISS) is a header only, the body is unchanged."""
    response = jsonify(payload)
    if cache_status:
        response.headers['X-Cache'] = cache_status
    return response


def cached_prediction(scope, data, compute):
    """Serve `compute()` through the result cache.

    compute() returns a dict for a successful (200) prediction, or a ready-made
    Flask error response. Only dicts are cached, so errors are always recomputed.
    """
    key = ResultCache.make_key(scope, data)
    cached = result_cache.get(key)
    if cached is not None:
        # Re-serialise through jsonify so the body is byte-identical to a fresh result.
        return json_ok(json.loads(cached), 'HIT')
    result = compute()
    if isinstance(result, dict):
        result_cache.put(key, result)
        return json_ok(result, 'MISS')
    return result


@app.errorhandler(RequestEntityTooLarge)
def handle_request_too_large(_exc):
    return too_large_response()


@app.errorhandler(HTTPException)
def handle_http_exception(exc):
    """JSON (not HTML) for 404/405/malformed requests, in the shared error shape."""
    name = re.sub(r'\W+', '_', (exc.name or 'error').lower()).strip('_')
    return error_response(name, exc.description or exc.name, exc.code or 500, code=name.upper())


@app.errorhandler(Exception)
def handle_unexpected_exception(_exc):
    log.exception('Unhandled error on %s %s', request.method, request.path)
    return error_response('internal_error', 'Unexpected server error.', 500, code='INTERNAL_ERROR')


# ─── Upload helpers ──────────────────────────────────────────────────────────
def enforce_request_size_limit():
    if request.content_length is not None and request.content_length > MAX_UPLOAD_BYTES:
        return too_large_response()
    return None


def get_upload(kind, *field_names, missing_noun=None):
    """Return (FileStorage, None) or (None, error_response) for the first present field."""
    size_error = enforce_request_size_limit()
    if size_error:
        return None, size_error
    if not any(name in request.files for name in field_names):
        return None, error_response('no_file', f'No {missing_noun or kind} provided.', 400, code='NO_FILE')
    file = next(request.files[name] for name in field_names if name in request.files)
    if not file or file.filename == '':
        return None, error_response('no_file', f'No valid {kind} file provided.', 400, code='NO_FILE')
    return file, None


def read_limited_file(file_storage, max_bytes):
    total = 0
    chunks = []
    while True:
        chunk = file_storage.stream.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            return None, too_large_response('File')
        chunks.append(chunk)
    return b''.join(chunks), None


def read_upload_bytes(file, kind):
    """Read the whole upload (size-capped). Returns (bytes, None) or (None, error_response)."""
    data, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
    if size_err:
        return None, size_err
    if not data:
        return None, error_response('empty_file', f'{kind.capitalize()} file is empty.', 400, code='EMPTY_FILE')
    return data, None


def remove_quietly(path):
    """Delete a temp file if it exists; never raise from cleanup."""
    if path:
        try:
            if os.path.exists(path):
                os.remove(path)
        except OSError:
            log.warning('Could not delete temp file %s', path)


# ─── Inference helpers ───────────────────────────────────────────────────────
def run_with_timeout(fn, timeout_seconds, lock_key):
    """Run fn on the shared inference pool, returning (result, error_response).

    The call is serialised on inference_lock(lock_key) (one lock per model)
    inside the worker, so the timeout also covers time spent waiting for that
    model. lock_key=None runs unlocked. Exceptions raised by fn propagate.
    """
    def _task():
        if lock_key is None:
            return fn()
        with inference_lock(lock_key):
            return fn()

    future = _inference_executor.submit(_task)
    try:
        return future.result(timeout=timeout_seconds), None
    except TimeoutError:
        future.cancel()
        log.warning('Inference timed out after %ss', timeout_seconds)
        return None, error_response(
            error='inference_timeout',
            message='Inference timed out. Please try again with a clearer file.',
            status=504,
            code='INFERENCE_TIMEOUT',
        )

# ─── Image helpers ───────────────────────────────────────────────────────────
def decode_image_rgb(image_bytes, max_dim=None):
    """Decode image bytes, fix EXIF orientation and flatten to RGB.

    With max_dim, very large JPEGs (> DRAFT_DECODE_MIN_PIXELS) are decoded at a
    reduced scale (libjpeg DCT scaling via Image.draft) that still keeps the
    longest side >= max_dim, so 48-108 MP photos don't need hundreds of MB.
    The caller still resizes. Raises ValueError for corrupt, unsupported or
    absurdly large images.
    """
    try:
        image = Image.open(BytesIO(image_bytes))
    except Exception as exc:
        log.info('[ImageDecode] rejected upload: %s', exc)
        raise ValueError('Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.')
    width, height = image.size
    if width <= 0 or height <= 0:
        raise ValueError('Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.')
    if width * height > MAX_IMAGE_PIXELS:
        # Checked from the header, before any pixel data is decoded.
        raise ValueError(
            f'Image is too large ({width}x{height}). Please upload a photo under '
            f'{MAX_IMAGE_PIXELS // 1_000_000} megapixels.'
        )
    try:
        if (max_dim and image.format == 'JPEG' and width * height > DRAFT_DECODE_MIN_PIXELS
                and max(width, height) > 2 * max_dim):
            scale = max_dim / max(width, height)
            image.draft('RGB', (max(1, int(width * scale)), max(1, int(height * scale))))
        image.load()
        # Phone photos are often stored sideways with an EXIF rotation tag.
        image = ImageOps.exif_transpose(image)
        if image.mode in ('RGBA', 'LA') or (image.mode == 'P' and 'transparency' in image.info):
            # Flatten transparency onto white instead of PIL's default black.
            rgba = image.convert('RGBA')
            background = Image.new('RGB', rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.split()[-1])
            image = background
        else:
            image = image.convert('RGB')
    except Exception as exc:
        log.info('[ImageDecode] rejected upload: %s', exc)
        raise ValueError('Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.')
    return image


def prepare_inference_image(image_bytes):
    """Decode, fix EXIF orientation, convert to RGB and cap the longest side at
    IMAGE_MAX_DIM, returning a BGR uint8 array that every YOLO model reuses.

    The image is JPEG-encoded (quality 90) and decoded with OpenCV entirely in
    memory. That is bit-identical to the previous "write temp JPEG, let YOLO
    cv2.imread it (once per model)" pipeline, without the disk round-trips.
    The round-trip matters: the breed model is sensitive to the JPEG
    artefacts it was validated with (stray-dog.jpg: Shiba 0.68 via JPEG vs
    0.38 + a spurious mixed-breed flag when fed the raw resized pixels).
    """
    image = decode_image_rgb(image_bytes, max_dim=IMAGE_MAX_DIM)

    width, height = image.size
    max_dim = max(width, height)
    if max_dim > IMAGE_MAX_DIM:
        scale = IMAGE_MAX_DIM / max_dim
        new_size = (max(1, int(width * scale)), max(1, int(height * scale)))
        image = image.resize(new_size, Image.LANCZOS)

    buffer = BytesIO()
    image.save(buffer, format='JPEG', quality=90)
    bgr = cv2.imdecode(np.frombuffer(buffer.getbuffer(), dtype=np.uint8), cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError('Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.')
    return bgr


# ─── Lazy model loading ──────────────────────────────────────────────────────
# Each loader records its own failure in model_load_errors (shown by /health)
# so a broken model only disables the endpoints that need it.
def _record_load_error(key, message):
    with _load_errors_lock:
        model_load_errors[key] = message
    log.error('[ModelLoad] %s: %s', key, message)
    return message


def _clear_load_error(key):
    with _load_errors_lock:
        model_load_errors.pop(key, None)


def load_errors_snapshot():
    with _load_errors_lock:
        return dict(model_load_errors)


# Every loader runs under load_lock(<model key>): concurrent first requests for
# the same model load it once, while unrelated models load in parallel (a slow
# YAMNet download never blocks the OCR or YOLO endpoints).
def _load_yamnet():
    global yamnet_model
    with load_lock('yamnet'):
        if yamnet_model is not None:
            return None
        try:
            yamnet_model = hub.load(YAMNET_HANDLE)
            _clear_load_error('yamnet')
            log.info('YAMNet loaded successfully.')
            return None
        except Exception as exc:
            return _record_load_error('yamnet', f'Failed to load YAMNet: {exc}')


def _load_emotion_model(pet_type):
    global cat_rf_model, dog_rf_model
    if pet_type not in ('cat', 'dog'):
        return f'Unknown pet type: {pet_type}'
    key = f'emotion_{pet_type}'
    with load_lock(key):
        if (cat_rf_model if pet_type == 'cat' else dog_rf_model) is not None:
            return None
        path = CAT_MODEL_PATH if pet_type == 'cat' else DOG_MODEL_PATH
        if not os.path.exists(path):
            return _record_load_error(key, f'{pet_type.capitalize()} emotion model not found at {path}')
        try:
            model = joblib.load(path)
        except Exception as exc:
            return _record_load_error(key, f'Failed to load {pet_type} emotion model: {exc}')
        if pet_type == 'cat':
            cat_rf_model = model
        else:
            dog_rf_model = model
        _clear_load_error(key)
        log.info('%s emotion model loaded successfully.', pet_type.capitalize())
        return None


def _load_audio_classifier():
    """Optional species gate. Failure only disables the gate, never the endpoint."""
    global audio_classifier_model
    with load_lock('audio_classifier'):
        if audio_classifier_model is not None:
            return None
        if not os.path.exists(AUDIO_CLASSIFIER_PATH):
            _record_load_error('audio_classifier', f'audio_classifier.keras not found at {AUDIO_CLASSIFIER_PATH}. Species gate disabled.')
            return None

        errors = []
        model = None
        try:
            model = tf.keras.models.load_model(AUDIO_CLASSIFIER_PATH, compile=False)
        except Exception as exc:
            errors.append(f'keras: {exc}')

        if model is None:
            try:
                model = tf.saved_model.load(AUDIO_CLASSIFIER_PATH)
            except Exception as exc:
                errors.append(f'saved_model: {exc}')

        if model is not None:
            audio_classifier_model = model
            _clear_load_error('audio_classifier')
            log.info('Audio classifier loaded successfully - species gate ACTIVE.')
        else:
            _record_load_error('audio_classifier', 'All classifier loading strategies failed. Species gate disabled. ' + '; '.join(errors))
        return None


def _load_yolo(key, path, label):
    """Load a YOLO model, returning (model, error). Caller holds load_lock(key)."""
    if not os.path.exists(path):
        return None, _record_load_error(key, f'{label} model not found at {path}')
    try:
        model = YOLO(path)
    except Exception as exc:
        return None, _record_load_error(key, f'Failed to load {label} model: {exc}')
    _clear_load_error(key)
    log.info('%s YOLOv8 model loaded successfully.', label)
    return model, None


def _load_eye_disease_model(pet_type):
    global cat_eye_disease_model, dog_eye_disease_model
    key = f'eye_{pet_type}'
    with load_lock(key):
        if pet_type == 'cat':
            if cat_eye_disease_model is None:
                cat_eye_disease_model, err = _load_yolo(key, CAT_EYE_DISEASE_MODEL_PATH, 'Cat eye disease')
                return err
            return None
        if dog_eye_disease_model is None:
            dog_eye_disease_model, err = _load_yolo(key, DOG_EYE_DISEASE_MODEL_PATH, 'Dog eye disease')
            return err
        return None


def _load_detection_model():
    """Optional cat/dog species gate for image endpoints."""
    global cat_dog_detection_model
    with load_lock('cat_dog_detection'):
        if cat_dog_detection_model is None:
            cat_dog_detection_model, _ = _load_yolo('cat_dog_detection', CAT_DOG_DETECTION_MODEL_PATH, 'Cat/Dog detection')
    return None


def _load_breed_model():
    global pet_breed_model
    with load_lock('breed'):
        if pet_breed_model is None:
            pet_breed_model, err = _load_yolo('breed', PET_BREED_MODEL_PATH, 'Pet breed')
            return err
        return None


def ensure_emotion_assets(pet_type):
    err = _load_yamnet()
    if err:
        return err
    err = _load_emotion_model(pet_type)
    if err:
        return err
    _load_audio_classifier()
    return None


def ensure_eye_disease_assets(pet_type):
    _load_detection_model()
    return _load_eye_disease_model(pet_type)


def ensure_breed_assets():
    _load_detection_model()
    return _load_breed_model()


# ─── Audio preprocessing ─────────────────────────────────────────────────────
def colab_preprocess_audio(audio):
    """Normalise waveform to RMS 0.1 and hard-clip to [-1, 1].

    Applied only to the audio classifier (species gate) path — must match
    the preprocessing used during audio_classifier.keras training exactly.
    """
    audio = audio.astype(np.float32)
    rms = np.sqrt(np.mean(audio ** 2))
    if rms > 0:
        audio = audio * (0.1 / rms)
    return np.clip(audio, -1.0, 1.0).astype(np.float32)


def preprocess_audio_for_dog_emotion(waveform):
    """Dog-specific audio conditioning before YAMNet embedding extraction.

    Dog vocalisations occupy a different spectral/amplitude range than cat
    sounds, so three steps are applied:

    1. Silence trim  — strips leading/trailing silence (top_db=30 keeps soft
                       whines) so quiet frames don't dilute mean-pooled embeddings.
    2. Pre-emphasis  — 1st-order high-shelf filter (α=0.97) boosts high-frequency
                       energy dominant in barks/whines that phone mics roll off.
    3. RMS normalise — scales to target RMS 0.1 then hard-clips to [-1, 1],
                       matching the Colab training amplitude pipeline.

    Applied only to the dog emotion path; cat and species-gate paths use their
    own preprocessing.
    """
    audio = waveform.astype(np.float32)

    audio_trimmed, _ = librosa.effects.trim(audio, top_db=30)
    if audio_trimmed.size < TARGET_SAMPLE_RATE * 0.1:
        audio_trimmed = audio

    alpha = 0.97
    audio_pe = np.append(audio_trimmed[0], audio_trimmed[1:] - alpha * audio_trimmed[:-1])

    rms = np.sqrt(np.mean(audio_pe ** 2))
    if rms > 0:
        audio_pe = audio_pe * (0.1 / rms)

    return np.clip(audio_pe, -1.0, 1.0).astype(np.float32)


def preprocess_audio_for_cat_emotion(waveform):
    """Cat emotion preprocessing — must match the Colab training pipeline exactly.

    The cat RF model was trained on fixed 3-second windows, so every training
    sample produced ~18 YAMNet frames.  Variable-length audio shifts the
    mean-pooled embedding distribution and causes misclassification.

    Steps applied (identical to Colab):
    1. Pad-or-truncate to TARGET_SAMPLES (16000 × 3 = 48000 samples).
       Short clips are zero-padded; long clips keep the first 3 s.
    2. RMS normalise to 0.1 then hard-clip to [-1, 1].
    """
    audio = waveform.astype(np.float32)

    if audio.size < TARGET_SAMPLES:
        audio = np.pad(audio, (0, TARGET_SAMPLES - audio.size))
    else:
        audio = audio[:TARGET_SAMPLES]

    rms = np.sqrt(np.mean(audio ** 2))
    if rms > 0:
        audio = audio * (0.1 / rms)

    return np.clip(audio, -1.0, 1.0).astype(np.float32)


_AUDIO_FORMAT_ERROR = 'Unsupported or corrupt audio file. Please upload a WAV, MP3, M4A, AAC, OGG or WEBM recording.'


def _decode_audio_in_memory(audio_bytes):
    """Decode formats libsndfile understands (WAV/FLAC/OGG/MP3) straight from
    memory, reading only the first MAX_AUDIO_SECONDS. Returns None if libsndfile
    cannot parse the container (the caller then falls back to a temp file)."""
    try:
        with sf.SoundFile(BytesIO(audio_bytes)) as snd:
            waveform, _ = librosa.load(snd, sr=TARGET_SAMPLE_RATE, mono=True, duration=MAX_AUDIO_SECONDS)
        return waveform
    except Exception:
        return None


def _decode_audio_via_temp_file(audio_bytes, suffix):
    """librosa on a temp file (audioread backends), then an ffmpeg conversion for
    m4a/aac/webm/3gp phone recordings. Temp files are always removed."""
    temp_path = None
    converted_path = None
    try:
        fd, temp_path = tempfile.mkstemp(suffix=suffix)
        with os.fdopen(fd, 'wb') as tmp:
            tmp.write(audio_bytes)

        try:
            waveform, _ = librosa.load(
                temp_path, sr=TARGET_SAMPLE_RATE, mono=True, duration=MAX_AUDIO_SECONDS,
            )
            return waveform
        except Exception as exc:
            if imageio_ffmpeg is None:
                log.warning('[AudioDecode] librosa failed and imageio-ffmpeg is not installed: %s', exc)
                raise ValueError(_AUDIO_FORMAT_ERROR)

        converted_path = f'{temp_path}.wav'
        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
        try:
            conversion = subprocess.run(
                [ffmpeg_exe, '-nostdin', '-y', '-i', temp_path, '-t', str(MAX_AUDIO_SECONDS),
                 '-ac', '1', '-ar', str(TARGET_SAMPLE_RATE), converted_path],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                errors='replace',
                check=False,
                timeout=FFMPEG_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            raise ValueError('Audio conversion timed out.')
        if conversion.returncode != 0 or not os.path.exists(converted_path):
            err_lines = (conversion.stderr or '').strip().splitlines()
            log.info('[AudioDecode] ffmpeg failed: %s', err_lines[-1] if err_lines else 'unknown error')
            raise ValueError(_AUDIO_FORMAT_ERROR)

        try:
            waveform, _ = librosa.load(converted_path, sr=TARGET_SAMPLE_RATE, mono=True)
        except Exception as exc:
            log.info('[AudioDecode] reading ffmpeg output failed: %s', exc)
            raise ValueError(_AUDIO_FORMAT_ERROR)
        return waveform
    finally:
        remove_quietly(temp_path)
        remove_quietly(converted_path)


def preprocess_audio_for_yamnet(audio_bytes, filename):
    """Decode audio bytes and return the raw waveform (16 kHz mono float32).

    librosa resamples to 16 kHz and downmixes to mono (what YAMNet expects).
    Decoding is capped at MAX_AUDIO_SECONDS (longer recordings are truncated,
    never fully decoded). WAV/FLAC/OGG/MP3 decode in memory; other containers
    (m4a/aac/webm/3gp from phone recorders) go through a temp file and, if
    needed, an ffmpeg conversion via imageio-ffmpeg.
    """
    waveform = _decode_audio_in_memory(audio_bytes)
    if waveform is None:
        # Only a short, sanitised extension from the client name is used.
        suffix = re.sub(r'[^A-Za-z0-9.]', '', os.path.splitext(filename or '')[-1])[:10] or '.wav'
        waveform = _decode_audio_via_temp_file(audio_bytes, suffix)

    if waveform is None or waveform.size == 0:
        raise ValueError('Audio file is empty or unreadable.')
    if waveform.size < TARGET_SAMPLE_RATE * MIN_AUDIO_SECONDS:
        raise ValueError(
            f'Audio is too short ({waveform.size / TARGET_SAMPLE_RATE:.2f}s). '
            f'Please record at least {MIN_AUDIO_SECONDS:g} seconds of your pet.'
        )
    if not np.all(np.isfinite(waveform)):
        waveform = np.nan_to_num(waveform)
    return waveform.astype(np.float32)


def classify_audio_species(waveform):
    """Classify audio as 'cat', 'dog', or 'none' using audio_classifier.keras.

    The classifier expects YAMNet embeddings (shape [1, 1024]) as input, not raw
    waveform samples.  Embeddings are extracted via yamnet_model first, then
    mean-pooled across frames before being passed to the classifier.
    """
    if audio_classifier_model is None:
        raise RuntimeError('Audio classifier model is not loaded.')
    if yamnet_model is None:
        raise RuntimeError('YAMNet not loaded — cannot extract embeddings for species classification.')

    waveform_clf = colab_preprocess_audio(waveform)

    _, embeddings, _ = yamnet_model(tf.convert_to_tensor(waveform_clf, dtype=tf.float32))
    embeddings_np = embeddings.numpy()

    if embeddings_np.ndim != 2 or embeddings_np.shape[0] == 0:
        raise ValueError('Could not extract YAMNet embeddings for species classification.')

    feature_vector = np.mean(embeddings_np, axis=0)
    input_tensor = tf.convert_to_tensor(feature_vector.reshape(1, -1), dtype=tf.float32)

    try:
        predictions = audio_classifier_model(input_tensor, training=False)
    except TypeError:
        infer = audio_classifier_model.signatures.get('serving_default')
        if infer is None:
            infer = list(audio_classifier_model.signatures.values())[0]
        output_key = list(infer.structured_outputs.keys())[0]
        predictions = infer(input_tensor)[output_key]

    raw_out = predictions[0]
    probs = raw_out.numpy() if hasattr(raw_out, 'numpy') else np.array(raw_out)
    predicted_index = int(np.argmax(probs))
    species = AUDIO_CLASSIFIER_LABELS.get(predicted_index, 'none')
    confidence = float(probs[predicted_index])

    log.info('[Classifier] detected=%s confidence=%.3f probs=%s', species, confidence,
             dict(zip(AUDIO_CLASSIFIER_LABELS.values(), probs.tolist())))
    return species, confidence


def predict_from_waveform(waveform, rf_model, pet_type='cat'):
    if pet_type == 'dog':
        waveform = preprocess_audio_for_dog_emotion(waveform)
    elif pet_type == 'cat':
        waveform = preprocess_audio_for_cat_emotion(waveform)

    _, embeddings, _ = yamnet_model(tf.convert_to_tensor(waveform, dtype=tf.float32))
    embeddings_np = embeddings.numpy()
    if embeddings_np.ndim != 2 or embeddings_np.shape[0] == 0:
        raise ValueError('Could not extract YAMNet embeddings from audio.')

    feature_vector = np.mean(embeddings_np, axis=0)
    if feature_vector.shape[0] != 1024:
        raise ValueError(f'Unexpected embedding size: {feature_vector.shape[0]}. Expected 1024.')

    features = feature_vector.reshape(1, -1)
    probabilities = rf_model.predict_proba(features)[0]
    class_indices = rf_model.classes_

    label_by_index = DOG_LABEL_BY_INDEX if pet_type == 'dog' else CAT_LABEL_BY_INDEX
    expected_labels = EMOTION_LABELS_BY_PET.get(pet_type, list(label_by_index.values()))
    all_emotions = {label: 0.0 for label in expected_labels}
    valid_label_lookup = {label.lower(): label for label in expected_labels}

    for class_idx, prob in zip(class_indices, probabilities):
        label = None
        if isinstance(class_idx, (np.integer, int, np.int32, np.int64)):
            label = label_by_index.get(int(class_idx))
        elif isinstance(class_idx, str):
            label = valid_label_lookup.get(class_idx.strip().lower())
        else:
            try:
                label = label_by_index.get(int(class_idx))
            except (TypeError, ValueError):
                label = None

        if label:
            all_emotions[label] = float(prob)

    if all(score == 0.0 for score in all_emotions.values()):
        all_emotions = {}
        for class_idx, prob in zip(class_indices, probabilities):
            raw = str(class_idx).strip()
            label = raw[:1].upper() + raw[1:] if raw else 'Unknown'
            all_emotions[label] = float(prob)

    predicted_label = max(all_emotions, key=all_emotions.get)
    confidence = float(all_emotions[predicted_label])
    rounded_all = {label: round(score, 6) for label, score in all_emotions.items()}
    return predicted_label, confidence, rounded_all


# ─── Health Check ─────────────────────────────────────────────────────────────
@app.route('/health', methods=['GET'])
def health():
    """Liveness + per-model status. Models load lazily, so False can simply mean
    "not requested yet"; failed loads are listed in model_load_errors."""
    return jsonify({
        'status': 'OK',
        'service': 'Animal Rescue AI Services',
        'model_load_errors': load_errors_snapshot(),
        'models_loaded': {
            'yamnet': yamnet_model is not None,
            'emotion_cat': cat_rf_model is not None,
            'emotion_dog': dog_rf_model is not None,
            'audio_classifier': audio_classifier_model is not None,
            'eye_cat': cat_eye_disease_model is not None,
            'eye_dog': dog_eye_disease_model is not None,
            'cat_dog_detection': cat_dog_detection_model is not None,
            'breed': pet_breed_model is not None,
            'ocr': ocr_engine is not None,
        },
        'warmup': warmup_status(),
        'result_cache': result_cache.stats(),
    })


# ─── Emotion Detection ────────────────────────────────────────────────────────
def resolve_emotion_model(pet_type):
    return dog_rf_model if pet_type == 'dog' else cat_rf_model


def predict_emotion_for_pet(pet_type):
    file, upload_err = get_upload('audio', 'file', missing_noun='audio file')
    if upload_err:
        return upload_err
    # Validate (size/empty) before touching any model so bad uploads fail fast.
    audio_bytes, read_err = read_upload_bytes(file, 'audio')
    if read_err:
        return read_err
    return cached_prediction(
        f'emotion:{pet_type}', audio_bytes,
        lambda: _compute_emotion(pet_type, audio_bytes, file.filename),
    )


def _compute_emotion(pet_type, audio_bytes, filename):
    """Success payload dict, or an error response (never cached)."""
    load_error = ensure_emotion_assets(pet_type)
    active_model = resolve_emotion_model(pet_type)
    if load_error or active_model is None or yamnet_model is None:
        return model_unavailable_response(
            'Emotion model is not available. Check server logs.', 'yamnet', f'emotion_{pet_type}',
        )

    try:
        raw_waveform = preprocess_audio_for_yamnet(audio_bytes, filename)

        if audio_classifier_model is not None:
            gate, timeout_err = run_with_timeout(
                lambda: classify_audio_species(raw_waveform), INFERENCE_TIMEOUT_SECONDS, 'yamnet',
            )
            if timeout_err:
                return timeout_err
            detected_species, classifier_confidence = gate

            if detected_species != pet_type:
                if detected_species == 'none':
                    reason = (
                        f'The uploaded audio does not appear to contain a {pet_type} sound. '
                        'Please upload a clear recording of your pet.'
                    )
                else:
                    reason = (
                        f'The uploaded audio sounds like a {detected_species}, '
                        f'not a {pet_type}. Please upload the correct audio for this section.'
                    )

                return error_response(
                    error='audio_mismatch',
                    message=reason,
                    status=422,
                    code='AUDIO_MISMATCH',
                    extra={
                        'detected_species': detected_species,
                        'expected_species': pet_type,
                        'classifier_confidence': round(classifier_confidence, 6),
                    },
                )

        prediction, timeout_err = run_with_timeout(
            lambda: predict_from_waveform(raw_waveform, active_model, pet_type), INFERENCE_TIMEOUT_SECONDS,
            'yamnet',
        )
        if timeout_err:
            return timeout_err
        emotion, confidence, all_emotions = prediction

        return {
            'emotion': emotion,
            'confidence': round(confidence, 6),
            'all_emotions': all_emotions,
            'pet_type': pet_type,
            'advice': get_emotion_advice(emotion, pet_type),
            'audio_duration_seconds': round(raw_waveform.size / TARGET_SAMPLE_RATE, 2),
        }
    except ValueError as exc:
        return error_response('invalid_input', str(exc), 400, code='INVALID_INPUT')
    except Exception:
        return internal_error_response(f'Emotion:{pet_type}', 'Emotion inference failed.')


@app.route('/predict/emotion', methods=['POST'])
@app.route('/predict/emotion/cat', methods=['POST'])
def predict_cat_emotion():
    return predict_emotion_for_pet('cat')


@app.route('/predict/emotion/dog', methods=['POST'])
def predict_dog_emotion():
    return predict_emotion_for_pet('dog')


def get_emotion_advice(emotion, pet_type='cat'):
    advice_map_cat = {
        'Angry': 'Give your cat space, reduce stimulation, and avoid forcing contact until it calms down.',
        'Defense': 'Your cat seems defensive. Speak softly, keep distance, and remove nearby stress triggers.',
        'Distressed': 'Your cat may be distressed. Check for discomfort, provide a quiet area, and monitor closely.',
        'Fighting': 'Possible aggressive escalation detected. Separate animals safely and consult a vet if repeated.',
        'Happy': 'Your cat sounds happy. Continue positive interaction and enrichment.',
    }
    advice_map_dog = {
        'Angry': 'Your dog may be agitated. Reduce triggers and avoid direct confrontation until calm.',
        'Calm': 'Your dog sounds calm. Keep a stable routine and continue gentle positive interaction.',
        'Distressed': 'Your dog may be stressed. Check for pain, fear, or environmental stressors.',
        'Neutral': 'Your dog seems neutral. Continue observing body language and maintain a reassuring environment.',
    }
    selected_map = advice_map_dog if pet_type == 'dog' else advice_map_cat
    return selected_map.get(emotion, 'Monitor your pet closely.')


# ─── Eye Disease Detection ────────────────────────────────────────────────────

def get_eye_severity(disease):
    severity_map = {
        'Healthy': 'Normal',
        'Conjunctivitis': 'Mild',
        'conjunctivitis': 'Mild',
        'Cataracts': 'Moderate',
        'Cataract': 'Moderate',
        'cataract': 'Moderate',
        'Corneal_Ulcer': 'Severe',
        'Corneal Ulcer': 'Severe',
        'Glaucoma': 'Severe',
        'glaucoma': 'Severe',
        'Uveitis': 'Moderate',
        'Entropion': 'Moderate',
        'cherry eye': 'Moderate',
        'iris atrophy': 'Moderate',
    }
    return severity_map.get(disease, 'Moderate')


def get_eye_recommendation(disease):
    recs = {
        'Healthy': 'No issues detected. Keep up regular vet check-ups.',
        'Conjunctivitis': 'Consult a vet for antibiotic eye drops. Keep the eye clean.',
        'conjunctivitis': 'Consult a vet for antibiotic eye drops. Keep the eye clean.',
        'Cataracts': 'Veterinary surgical evaluation recommended. Monitor vision closely.',
        'Cataract': 'Veterinary surgical evaluation recommended. Monitor vision.',
        'cataract': 'Veterinary surgical evaluation recommended. Monitor vision closely.',
        'Glaucoma': 'Urgent vet visit required. Glaucoma can cause blindness quickly.',
        'glaucoma': 'Urgent vet visit required. Glaucoma can cause blindness quickly.',
        'Corneal_Ulcer': 'Immediate vet care needed. Do not rub the eye.',
        'Corneal Ulcer': 'Immediate vet care needed. Do not rub the eye.',
        'Uveitis': 'Vet visit recommended. Anti-inflammatory treatment may be needed.',
        'Entropion': 'Surgical correction may be required. Consult an ophthalmologist vet.',
        'cherry eye': 'Vet visit recommended. Surgical repositioning of the gland may be needed.',
        'iris atrophy': 'Monitor your dog\'s vision. Consult a vet for regular eye exams.',
    }
    return recs.get(disease, 'Consult your veterinarian.')


def detect_species_from_image(image):
    """Run cat_dog_detection model on an in-memory BGR image array.

    Returns (species, confidence, timeout_error) where species is 'cat', 'dog',
    or None (nothing above SPECIES_GATE_THRESHOLD). If the detection model is
    unavailable, returns ('unavailable', 0.0, None) so callers skip the gate.
    """
    if cat_dog_detection_model is None:
        return 'unavailable', 0.0, None

    results, timeout_err = run_with_timeout(
        lambda: cat_dog_detection_model(image, verbose=False),
        INFERENCE_TIMEOUT_SECONDS, 'cat_dog_detection',
    )
    if timeout_err:
        return None, 0.0, timeout_err
    model_names = cat_dog_detection_model.names
    best_conf = 0.0
    best_cls = None
    for r in results:
        boxes = r.boxes
        if boxes is None or len(boxes) == 0:
            continue
        for i in range(len(boxes)):
            cls_id = int(boxes.cls[i].item())
            conf = float(boxes.conf[i].item())
            cls_name = model_names.get(cls_id, '').lower() if model_names else None
            if cls_name and conf > best_conf:
                best_conf = conf
                best_cls = cls_name

    if best_conf < SPECIES_GATE_THRESHOLD:
        return None, best_conf, None
    return best_cls, best_conf, None


def image_species_gate(image, expected_species, subject):
    """Return an error response if the image is not of expected_species, else None.

    subject is the human-readable thing we expect, e.g. "cat's eye".
    """
    detected_species, det_conf, timeout_err = detect_species_from_image(image)
    if timeout_err:
        return timeout_err
    if detected_species == 'unavailable':
        log.warning('[SpeciesGate] cat_dog_detection model unavailable - gate skipped.')
        return None
    log.info('[SpeciesGate] expected=%s detected=%s conf=%.3f', expected_species, detected_species, det_conf)
    if detected_species is None:
        return error_response(
            error='image_mismatch',
            message=f'No cat or dog was found in this image. Please upload a clear photo of your {subject}.',
            status=422,
            code='IMAGE_MISMATCH',
            extra={'detected_species': 'none', 'expected_species': expected_species},
        )
    if detected_species != expected_species:
        return error_response(
            error='image_mismatch',
            message=(
                f'This looks like a {detected_species} image. Please upload a photo of your '
                f'{subject} in the {expected_species} section.'
            ),
            status=422,
            code='IMAGE_MISMATCH',
            extra={
                'detected_species': detected_species,
                'expected_species': expected_species,
                'detection_confidence': round(det_conf, 4),
            },
        )
    return None


def _predict_eye_disease(pet_type):
    """Shared cat/dog eye disease flow using the matching YOLOv8 model."""
    file, upload_err = get_upload('image', 'file')
    if upload_err:
        return upload_err
    image_bytes, read_err = read_upload_bytes(file, 'image')
    if read_err:
        return read_err
    return cached_prediction(f'eye:{pet_type}', image_bytes, lambda: _compute_eye_disease(pet_type, image_bytes))


def _compute_eye_disease(pet_type, image_bytes):
    """Success payload dict, or an error response (never cached)."""
    class_names = CAT_EYE_DISEASE_CLASSES if pet_type == 'cat' else DOG_EYE_DISEASE_CLASSES
    tag = 'CatEyeDisease' if pet_type == 'cat' else 'DogEyeDisease'
    try:
        # Decode first: a corrupt upload is rejected without loading any model.
        image = prepare_inference_image(image_bytes)

        load_error = ensure_eye_disease_assets(pet_type)
        model = cat_eye_disease_model if pet_type == 'cat' else dog_eye_disease_model
        if load_error or model is None:
            return model_unavailable_response(
                f'{pet_type.capitalize()} eye disease model is not loaded. Check server logs.', f'eye_{pet_type}',
            )

        gate_error = image_species_gate(image, pet_type, f"{pet_type}'s eye")
        if gate_error:
            return gate_error

        results, timeout_err = run_with_timeout(
            lambda: model(image, verbose=False),
            INFERENCE_TIMEOUT_SECONDS, f'eye_{pet_type}',
        )
        if timeout_err:
            return timeout_err

        best_conf = 0.0
        best_cls = None
        all_detections = {}

        for r in results:
            boxes = r.boxes
            if boxes is None or len(boxes) == 0:
                continue
            for i in range(len(boxes)):
                cls_id = int(boxes.cls[i].item())
                conf = float(boxes.conf[i].item())
                cls_name = class_names[cls_id] if cls_id < len(class_names) else f'Class_{cls_id}'

                if cls_name not in all_detections or conf > all_detections[cls_name]:
                    all_detections[cls_name] = round(conf, 4)

                if conf > best_conf:
                    best_conf = conf
                    best_cls = cls_name

        log.info('[%s] best=%s confidence=%.3f all=%s', tag, best_cls, best_conf, all_detections)

        if best_cls is None or best_conf < EYE_DISEASE_CONFIDENCE_THRESHOLD:
            # Never invent a diagnosis. The dog model has no "Healthy" class, so
            # absence of detections is reported honestly rather than as Healthy.
            if pet_type == 'dog':
                hint = ('No eye condition was detected with enough confidence. If this is a clear, '
                        'well-lit close-up of the eye, no visible disease signs were found - '
                        'consult a vet if symptoms persist.')
            else:
                hint = ("Could not assess the eye with enough confidence. Please upload a clear, "
                        "well-lit close-up of your cat's eye.")
            return error_response(
                error='no_detection',
                message=hint,
                status=422,
                code='NO_DETECTION',
                extra={
                    'best_guess': best_cls.replace('_', ' ') if best_cls else None,
                    'confidence': round(best_conf, 4),
                },
            )

        for cls in class_names:
            if cls not in all_detections:
                all_detections[cls] = 0.0

        disease_display = best_cls.replace('_', ' ')
        if pet_type == 'dog':
            disease_display = disease_display.title()

        return {
            'disease': disease_display,
            'confidence': round(best_conf, 4),
            'all_diseases': all_detections,
            'severity': get_eye_severity(best_cls),
            'recommendation': get_eye_recommendation(best_cls),
            'pet_type': pet_type,
        }
    except ValueError as exc:
        return error_response('invalid_input', str(exc), 400, code='INVALID_INPUT')
    except Exception:
        return internal_error_response(tag, 'Eye disease inference failed.')


@app.route('/predict/eye-disease/cat', methods=['POST'])
def predict_cat_eye_disease():
    """Cat eye disease detection using YOLOv8 (cat_eyes_disease.pt).

    Classes: Cataracts, Conjunctivitis, Corneal_Ulcer, Glaucoma, Healthy, Uveitis
    """
    return _predict_eye_disease('cat')


@app.route('/predict/eye-disease/dog', methods=['POST'])
def predict_dog_eye_disease():
    """Dog eye disease detection using YOLOv8 (dog_eyes_disease.pt).

    Classes: cataract, cherry eye, conjunctivitis, glaucoma, iris atrophy
    """
    return _predict_eye_disease('dog')


# ─── Breed Detection ──────────────────────────────────────────────────────────

def _format_breed_name(raw_class_name):
    """Convert raw YOLO class name (e.g. 'dog_german_shepherd') to display name ('German Shepherd')."""
    name = raw_class_name
    for prefix in ('cat_', 'dog_'):
        if name.startswith(prefix):
            name = name[len(prefix):]
            break
    if name.endswith('-cat'):
        name = name[:-4]
    return name.replace('_', ' ').replace('-', ' ').title()


def _detect_breed_species(raw_class_name):
    """Determine whether a YOLO breed class belongs to 'cat' or 'dog'."""
    if raw_class_name in CAT_BREED_CLASSES:
        return 'cat'
    if raw_class_name in DOG_BREED_CLASSES:
        return 'dog'
    lower = raw_class_name.lower()
    if 'cat' in lower:
        return 'cat'
    if 'dog' in lower or 'husky' in lower:
        return 'dog'
    return 'unknown'


def _box_iou(a, b):
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def _breed_error(error, message, code, status=422, **extra):
    """Error dict for _run_breed_inference; http_status is popped by the route."""
    return error_payload(error, message, code=code, extra={'http_status': status, **extra})


def _run_breed_inference(image, species_filter=None):
    """Run pet_breed.pt YOLOv8 inference and return a structured result dict.

    Args:
        image: The uploaded image (BGR array from prepare_inference_image).
        species_filter: 'cat' or 'dog' to restrict results, or None for all.

    Returns a dict ready for JSON response (with 'error' + 'http_status' on failure).
    """
    if pet_breed_model is None:
        raise RuntimeError('Pet breed model is not loaded. Check server logs.')

    # Species gate via cat_dog_detection.pt. The breed model is a detector
    # trained only on pets, so it will label buses/people as some breed; the
    # dedicated cat/dog detector lets us reject non-pet images.
    detected_species, det_conf, timeout_err = detect_species_from_image(image)
    if timeout_err:
        return _breed_error('inference_timeout', 'Inference timed out. Please try again with a clearer file.',
                            'INFERENCE_TIMEOUT', 504)

    results, timeout_err = run_with_timeout(
        lambda: pet_breed_model(image, verbose=False, conf=BREED_CANDIDATE_CONF),
        INFERENCE_TIMEOUT_SECONDS, 'breed',
    )
    if timeout_err:
        return _breed_error('inference_timeout', 'Inference timed out. Please try again with a clearer file.',
                            'INFERENCE_TIMEOUT', 504)
    model_names = pet_breed_model.names if hasattr(pet_breed_model, 'names') and pet_breed_model.names else None

    boxes_found = []  # (raw_name, conf, xyxy)
    for r in results:
        boxes = r.boxes
        if boxes is None or len(boxes) == 0:
            continue
        for i in range(len(boxes)):
            cls_id = int(boxes.cls[i].item())
            conf = float(boxes.conf[i].item())
            fallback = PET_BREED_CLASSES[cls_id] if cls_id < len(PET_BREED_CLASSES) else f'class_{cls_id}'
            cls_name = model_names.get(cls_id, fallback) if model_names else fallback
            boxes_found.append((cls_name, conf, [float(v) for v in boxes.xyxy[i].tolist()]))

    all_detections = {}
    for cls_name, conf, _ in boxes_found:
        if cls_name not in all_detections or conf > all_detections[cls_name]:
            all_detections[cls_name] = conf

    top_conf_any = max(all_detections.values()) if all_detections else 0.0
    if detected_species is None and top_conf_any < 0.70:
        # Neither detector is confident there is a pet in the picture.
        return _breed_error(
            'image_mismatch',
            f'No cat or dog was found in this image. Please upload a clear photo of your {species_filter or "pet"}.',
            'IMAGE_MISMATCH',
            detected_species='none',
            expected_species=species_filter,
        )

    if species_filter:
        allowed = CAT_BREED_CLASSES if species_filter == 'cat' else DOG_BREED_CLASSES
        filtered = {k: v for k, v in all_detections.items() if k in allowed}
        gate_says_other = detected_species in ('cat', 'dog') and detected_species != species_filter
        strong_other = gate_says_other and det_conf >= 0.60 and (not filtered or max(filtered.values()) < 0.60)
        if (all_detections and not filtered) or strong_other:
            if gate_says_other:
                actual_species = detected_species
            else:
                actual_species = _detect_breed_species(max(all_detections, key=all_detections.get))
            return _breed_error(
                'species_mismatch',
                f'This image appears to be a {actual_species}. Please upload a {species_filter} photo in the {species_filter} section.',
                'SPECIES_MISMATCH',
                detected_species=actual_species,
                expected_species=species_filter,
            )
        all_detections = filtered
        boxes_found = [b for b in boxes_found if b[0] in allowed]

    if not all_detections:
        return _breed_error(
            'no_detection',
            'Could not detect any pet breed in this image. Please upload a clear photo of your pet.',
            'NO_DETECTION',
        )

    sorted_breeds = sorted(all_detections.items(), key=lambda x: x[1], reverse=True)
    best_raw, best_conf = sorted_breeds[0]
    best_species = _detect_breed_species(best_raw)

    # Mixed-breed heuristic: a second, different breed of the same species is
    # detected on (roughly) the same animal while the top breed isn't dominant.
    # Requiring box overlap avoids calling two different pets in one photo "mixed".
    best_box = max((b for b in boxes_found if b[0] == best_raw), key=lambda b: b[1])
    secondary = {}
    for cls_name, conf, xyxy in boxes_found:
        if cls_name == best_raw or _detect_breed_species(cls_name) != best_species:
            continue
        if _box_iou(best_box[2], xyxy) >= MIXED_BREED_IOU_MIN and conf > secondary.get(cls_name, 0.0):
            secondary[cls_name] = conf
    secondary_sorted = sorted(secondary.items(), key=lambda x: x[1], reverse=True)
    is_mixed = bool(
        secondary_sorted
        and best_conf < MIXED_BREED_TOP1_MAX
        and secondary_sorted[0][1] >= MIXED_BREED_TOP2_MIN
    )

    # A mixed breed naturally splits confidence between parents, so accept it
    # when the combined top-2 evidence is strong even if top-1 alone is < 0.5.
    mixed_ok = is_mixed and best_conf + secondary_sorted[0][1] >= MIXED_BREED_TOP1_MAX
    if best_conf < BREED_CONFIDENCE_THRESHOLD and not mixed_ok:
        return _breed_error(
            'low_confidence',
            f'Breed detection confidence is too low ({best_conf * 100:.1f}%). Please upload a clearer photo of your pet.',
            'LOW_CONFIDENCE',
            confidence=round(best_conf, 4),
        )

    best_display = _format_breed_name(best_raw)

    top_breeds = [
        {
            'breed': _format_breed_name(raw_name),
            'confidence': round(conf, 4),
            'species': _detect_breed_species(raw_name).capitalize(),
        }
        for raw_name, conf in sorted_breeds[:5]
    ]
    top_predictions = [{'breed': b['breed'], 'confidence': b['confidence']} for b in top_breeds]

    mixed_breeds = []
    mixed_label = None
    if is_mixed:
        mixed_breeds = [best_display] + [_format_breed_name(n) for n, _ in secondary_sorted[:2]]
        mixed_label = ' / '.join(mixed_breeds) + ' mix'

    log.info('[BreedDetection] species_filter=%s detected=%s (%s) confidence=%.3f mixed=%s gate=%s:%.2f',
             species_filter, best_display, best_species, best_conf, is_mixed, detected_species, det_conf)

    return {
        'breed': best_display,
        'confidence': round(best_conf, 4),
        'species': best_species.capitalize(),
        'top_breeds': top_breeds,
        'top_predictions': top_predictions,
        'is_mixed': is_mixed,
        'mixed_breeds': mixed_breeds,
        'mixed_label': mixed_label,
    }


def _predict_breed(species_filter, tag):
    file, upload_err = get_upload('image', 'file')
    if upload_err:
        return upload_err
    image_bytes, read_err = read_upload_bytes(file, 'image')
    if read_err:
        return read_err
    return cached_prediction(
        f'breed:{species_filter or "any"}', image_bytes,
        lambda: _compute_breed(image_bytes, species_filter, tag),
    )


def _compute_breed(image_bytes, species_filter, tag):
    """Success payload dict, or an error response (never cached)."""
    try:
        # Decode first: a corrupt upload is rejected without loading any model.
        image = prepare_inference_image(image_bytes)

        load_error = ensure_breed_assets()
        if load_error or pet_breed_model is None:
            return model_unavailable_response('Pet breed model is not loaded. Check server logs.', 'breed')

        result = _run_breed_inference(image, species_filter=species_filter)

        if 'error' in result:
            status = result.pop('http_status', 422)
            return jsonify(result), status

        return result
    except ValueError as exc:
        return error_response('invalid_input', str(exc), 400, code='INVALID_INPUT')
    except Exception:
        return internal_error_response(tag, 'Breed inference failed.')


@app.route('/predict/breed/cat', methods=['POST'])
def predict_cat_breed():
    """Cat breed detection — only returns cat breed results."""
    return _predict_breed('cat', 'CatBreed')


@app.route('/predict/breed/dog', methods=['POST'])
def predict_dog_breed():
    """Dog breed detection — only returns dog breed results."""
    return _predict_breed('dog', 'DogBreed')


@app.route('/predict/breed', methods=['POST'])
def predict_breed():
    """Generic breed detection — returns best breed across all species."""
    return _predict_breed(None, 'Breed')


# ─── OCR: Automated Medical Records ───────────────────────────────────────────
# Images are read with RapidOCR (ONNX models bundled in the wheel); PDFs are
# read from their embedded text layer when present, otherwise each page is
# rendered with PyMuPDF and OCR'd. A rule-based parser then turns the text into
# structured fields (pet, vet, visit date, diagnosis, medications, ...).
# OCR_* limits are defined in the Configuration section at the top.


def ensure_ocr_engine():
    """Lazily create the single RapidOCR instance. Returns an error string or None."""
    global ocr_engine
    with load_lock('ocr'):
        if ocr_engine is not None:
            return None
        try:
            from rapidocr_onnxruntime import RapidOCR
            ocr_engine = RapidOCR()
            _clear_load_error('ocr')
            log.info('RapidOCR engine initialised.')
            return None
        except Exception as exc:
            return _record_load_error('ocr', f'Failed to initialise RapidOCR: {exc}')


def _prepare_ocr_image(image):
    """Grayscale + autocontrast (helps faded/low-contrast photos), then scale so
    small images are upscaled and huge ones capped. Returns an RGB numpy array."""
    gray = ImageOps.autocontrast(image.convert('L'), cutoff=1)
    width, height = gray.size
    max_dim = max(width, height)
    scale = 1.0
    if max_dim < OCR_MIN_DIM:
        scale = min(OCR_MIN_DIM / max_dim, 3.0)
    elif max_dim > OCR_MAX_DIM:
        scale = OCR_MAX_DIM / max_dim
    if scale != 1.0:
        gray = gray.resize((max(1, int(width * scale)), max(1, int(height * scale))), Image.LANCZOS)
    return np.array(gray.convert('RGB'))


def _order_ocr_lines(result):
    """Group RapidOCR boxes into reading-order lines (top-to-bottom, left-to-right).

    Slightly rotated phone photos are handled by estimating the dominant text
    angle from the boxes and de-rotating box centres before grouping rows.
    Returns (lines, mean_confidence).
    """
    items = []
    for entry in result or []:
        try:
            box, text, score = entry[0], str(entry[1]).strip(), float(entry[2])
        except Exception:
            continue
        if not text or score < OCR_MIN_SCORE:
            continue
        pts = np.array(box, dtype=float)
        width = float(np.linalg.norm(pts[1] - pts[0]))
        height = float(np.linalg.norm(pts[3] - pts[0]))
        angle = float(np.arctan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]))
        items.append({'text': text, 'score': score, 'c': pts.mean(axis=0),
                      'w': width, 'h': max(height, 1.0), 'angle': angle})
    if not items:
        return [], 0.0

    wide = [it['angle'] for it in items if it['w'] > 2 * it['h']]
    theta = float(np.median(wide)) if wide else 0.0
    cos_t, sin_t = np.cos(-theta), np.sin(-theta)
    for it in items:
        x, y = it['c']
        it['x'] = x * cos_t - y * sin_t
        it['y'] = x * sin_t + y * cos_t

    items.sort(key=lambda it: it['y'])
    rows = []
    for it in items:
        if rows:
            row = rows[-1]
            ref_h = min(row['h'], it['h'])
            if abs(it['y'] - row['y']) <= 0.55 * ref_h:
                row['items'].append(it)
                n = len(row['items'])
                row['y'] = (row['y'] * (n - 1) + it['y']) / n
                row['h'] = max(row['h'], it['h'])
                continue
        rows.append({'y': it['y'], 'h': it['h'], 'items': [it]})

    lines = []
    for row in rows:
        row_items = sorted(row['items'], key=lambda it: it['x'])
        parts = [row_items[0]['text']]
        for prev, cur in zip(row_items, row_items[1:]):
            gap = (cur['x'] - cur['w'] / 2) - (prev['x'] + prev['w'] / 2)
            # A wide gap usually separates columns; keep it visible to the parser.
            parts.append('   ' if gap > 1.5 * row['h'] else ' ')
            parts.append(cur['text'])
        lines.append(''.join(parts))

    total_chars = sum(len(it['text']) for it in items)
    confidence = sum(it['score'] * len(it['text']) for it in items) / max(total_chars, 1)
    return lines, confidence


def _ocr_image(image):
    """OCR one PIL image. Must run under the inference lock. Returns (lines, conf)."""
    result, _elapsed = ocr_engine(_prepare_ocr_image(image))
    return _order_ocr_lines(result)


def _alnum_count(text):
    return sum(ch.isalnum() for ch in text)


def _extract_pdf_pages(pdf_bytes):
    """Return (jobs, truncated): page jobs are ('text', lines) or ('image', PIL image);
    truncated is True when the PDF has more than OCR_MAX_PAGES pages.

    PyMuPDF is not thread-safe, so the whole document pass runs under _pdf_lock.
    """
    with _pdf_lock:
        return _extract_pdf_pages_locked(pdf_bytes)


def _extract_pdf_pages_locked(pdf_bytes):
    import fitz  # PyMuPDF

    try:
        doc = fitz.open(stream=pdf_bytes, filetype='pdf')
    except Exception as exc:
        log.info('[OCR] PDF open failed: %s', exc)
        raise ValueError('Invalid or corrupted PDF file.')
    try:
        if doc.needs_pass:
            raise ValueError('This PDF is password protected. Please upload an unlocked copy.')
        if doc.page_count == 0:
            raise ValueError('The PDF has no pages.')
        jobs = []
        zoom = OCR_PDF_DPI / 72.0
        for index in range(min(doc.page_count, OCR_MAX_PAGES)):
            page = doc.load_page(index)
            text = page.get_text('text', sort=True) or ''
            lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
            # Prefer the embedded text layer when it holds real content; scanned
            # pages have none (or just a few stray characters) and need OCR.
            if _alnum_count(text) >= 40:
                jobs.append(('text', lines))
                continue
            # Cap the render size so very large pages don't explode memory.
            page_zoom = min(zoom, OCR_MAX_DIM / max(page.rect.width, page.rect.height, 1))
            pix = page.get_pixmap(matrix=fitz.Matrix(page_zoom, page_zoom), alpha=False)
            # OCR runs on grayscale anyway (_prepare_ocr_image), so keep a compact
            # 1-channel copy: up to OCR_MAX_PAGES renders are held until OCR runs.
            image = Image.frombytes('RGB', (pix.width, pix.height), pix.samples).convert('L')
            pix = None
            jobs.append(('image', image))
        return jobs, doc.page_count > OCR_MAX_PAGES
    except ValueError:
        raise
    except Exception as exc:
        log.info('[OCR] PDF read failed: %s', exc)
        raise ValueError('Invalid or corrupted PDF file.')
    finally:
        doc.close()


# ── Structured extraction ────────────────────────────────────────────────────
_MONTHS = {
    'jan': 1, 'feb': 2, 'mar': 3, 'apr': 4, 'may': 5, 'jun': 6,
    'jul': 7, 'aug': 8, 'sep': 9, 'oct': 10, 'nov': 11, 'dec': 12,
}
_MONTH_RE = (r'(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|'
             r'aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?')
_DATE_PATTERNS = [
    ('ymd', re.compile(r'(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)')),
    ('dmy', re.compile(r'(?<!\d)(\d{1,2})\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?(\d{4}|\d{2})(?!\d)')),
    ('d_mon_y', re.compile(r'(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]*' + _MONTH_RE + r'[\s\-/.,]*(\d{4}|\d{2})(?!\d)', re.I)),
    # Day and year need a separator (or an ordinal suffix) so 'April 2025' isn't read as 20 April 2025.
    ('mon_d_y', re.compile(_MONTH_RE + r'[\s\-/.,]*(\d{1,2})(?:(?:st|nd|rd|th)[\s,\-/.]*|[\s,\-/.]+)(\d{4}|\d{2})(?!\d)', re.I)),
]


def _fix_ocr_digits(text):
    """Common OCR confusions inside numbers: O->0, l/I/|->1, S->5 next to digits."""
    table = {'O': '0', 'o': '0', 'l': '1', 'I': '1', '|': '1', 'S': '5'}
    return re.sub(r'(?<=\d)[OolI|S]|[OolI|S](?=\d)', lambda m: table[m.group(0)], text)


def parse_date(text, month_first=False):
    """Return the earliest date in text as YYYY-MM-DD, or None.

    month_first reads 03/04/2026 as 4 March (US style). The default reads it
    day first (3 April). Either way an impossible order is swapped.
    """
    if not text:
        return None
    text = _fix_ocr_digits(text)
    best = None
    for kind, pattern in _DATE_PATTERNS:
        for match in pattern.finditer(text):
            try:
                if kind == 'ymd':
                    y, m, d = int(match.group(1)), int(match.group(2)), int(match.group(3))
                elif kind == 'dmy':
                    a, b, y = int(match.group(1)), int(match.group(2)), int(match.group(3))
                    if month_first:
                        # Month-first (US) unless that is impossible.
                        d, m = (a, b) if a > 12 and b <= 12 else (b, a)
                    else:
                        # Day-first (local convention) unless that is impossible.
                        d, m = (b, a) if b > 12 and a <= 12 else (a, b)
                elif kind == 'd_mon_y':
                    d, m, y = int(match.group(1)), _MONTHS[match.group(2)[:3].lower()], int(match.group(3))
                else:
                    m, d, y = _MONTHS[match.group(1)[:3].lower()], int(match.group(2)), int(match.group(3))
                if y < 100:
                    y += 2000
                if not 1990 <= y <= 2100:
                    continue
                iso = datetime.date(y, m, d).isoformat()
            except (ValueError, KeyError):
                continue
            if best is None or match.start() < best[0]:
                best = (match.start(), iso)
            break
    return best[1] if best else None


# Canonical field -> label synonyms. Longer synonyms win (alternation is sorted).
_FIELD_LABELS = {
    'pet_name': ['pet name', 'patient name', 'animal name', 'name of pet', 'name of animal',
                 "pet's name", 'patient', 'animal', 'pet'],
    'species_breed': ['species / breed', 'species/breed', 'species & breed', 'species and breed'],
    'species': ['species', 'animal type', 'pet type', 'type of animal'],
    'breed': ['breed'],
    'age': ['age', 'age of pet', 'dob / age', 'age/sex', 'age / sex'],
    'sex': ['sex', 'gender'],
    'weight': ['body weight', 'weight', 'wt', 'b.wt', 'bw'],
    'owner_name': ['owner name', "owner's name", 'owner', 'client name', 'client', 'pet parent', 'guardian'],
    'vet_name': ['attending veterinarian', 'attending vet', 'veterinarian name', 'veterinarian',
                 'veterinary surgeon', 'vet name', 'examined by', 'treated by', 'consultant',
                 'doctor name', 'doctor', 'vet', 'dr name'],
    'clinic_name': ['clinic name', 'hospital name', 'clinic', 'hospital', 'practice'],
    'visit_date': ['date of visit', 'visit date', 'date of examination', 'examination date',
                   'exam date', 'consultation date', 'date of consultation', 'report date',
                   'date of report', 'date'],
    'follow_up_date': ['follow-up date', 'follow up date', 'followup date', 'follow-up', 'follow up',
                       'followup', 'next visit', 'next appointment', 'next due', 'recheck date',
                       'recheck', 're-check', 'revisit', 'review date', 'return visit'],
    'diagnosis': ['final diagnosis', 'provisional diagnosis', 'diagnosis', 'diagnosed with',
                  'assessment', 'impression', 'condition', 'dx'],
    'symptoms': ['chief complaint', 'presenting complaint', 'presenting signs', 'clinical signs',
                 'reason for visit', 'reason for consultation', 'complaint', 'symptoms', 'history',
                 'signs'],
    'notes': ['notes', 'note', 'remarks', 'advice', 'instructions', 'comments', 'recommendations',
              'recommendation', 'plan'],
    'medications': ['medications', 'medication', 'medicines', 'medicine', 'prescription',
                    'prescribed', 'treatment', 'drugs', 'rx'],
    'vaccinations': ['vaccinations given', 'vaccines given', 'vaccinations', 'vaccination',
                     'vaccines', 'vaccine', 'immunizations', 'immunisations', 'immunization'],
    'lab_results': ['laboratory results', 'lab results', 'lab report', 'test results',
                    'blood work', 'bloodwork', 'investigations', 'lab findings'],
}
# Labels that may appear at the start of a line without a colon. Everything
# else needs a separator so ordinary words in sentences aren't taken as labels.
_NO_COLON_OK = {
    'pet name', 'patient name', 'animal name', 'owner name', 'client name', 'species', 'breed',
    'weight', 'body weight', 'age', 'sex', 'gender', 'date of visit', 'visit date', 'diagnosis',
    'follow-up date', 'follow up date', 'vet name', 'veterinarian', 'attending vet', 'clinic name',
}
_SECTION_FIELDS = ('medications', 'vaccinations', 'lab_results')
_TEXT_FIELDS = ('diagnosis', 'symptoms', 'notes')


# Common OCR character confusions, tolerated inside LABELS only (never in values):
# l/I/i/1/| ('CIinic'), o/0 ('0wner'), m read as rn/rm ('Pet Narme').
_LABEL_CONFUSABLE = {'l': '[il1|]', 'i': '[il1|]', 'o': '[o0]', 'm': '(?:m|rn|rm)'}
_LABEL_KEY_TABLE = str.maketrans({'i': 'l', '1': 'l', '|': 'l', '0': 'o'})


def _label_pattern(label):
    # Tolerate OCR spacing/punctuation noise inside multi-word labels.
    parts = [''.join(_LABEL_CONFUSABLE.get(ch, re.escape(ch)) for ch in p) for p in re.split(r'[\s\-]+', label)]
    return r'[\s\-]*'.join(parts)


def _label_key(label):
    # OCR often drops or adds spaces ("OwnerName", "Follow-upDate"), so labels
    # are compared with all whitespace/hyphens removed, and with the
    # _LABEL_CONFUSABLE characters folded together.
    key = re.sub(r'[\s\-]+', '', label.lower())
    return re.sub(r'r[nm]', 'm', key).translate(_LABEL_KEY_TABLE)


_LABEL_LOOKUP = {}
for _field, _labels in _FIELD_LABELS.items():
    for _label in _labels:
        _LABEL_LOOKUP.setdefault(_label_key(_label), _field)
_ALL_LABELS = sorted({lbl for lbls in _FIELD_LABELS.values() for lbl in lbls}, key=len, reverse=True)
_NO_COLON_KEYS = {_label_key(lbl) for lbl in _NO_COLON_OK}
_LABEL_RE = re.compile(
    r'(?<![A-Za-z])(?P<label>' + '|'.join(_label_pattern(lbl) for lbl in _ALL_LABELS)
    + r')(?:\s*(?:given|administered|done|prescribed|details))?(?![A-Za-z])\s*(?P<sep>[:;：=]|\s[-–]\s|\.(?!\d{0,3}\.\d))?',
    re.I,
)
_SECTION_HEADER_WORDS = re.compile(
    r'\b(medications?|medicines?|prescriptions?|prescribed|treatment|drugs|rx|vaccinations?|vaccines?|'
    r'immuni[sz]ations?|lab(?:oratory)?|results?|reports?|tests?|blood\s*work|investigations|'
    r'findings|given|administered|plan|page\s*\d+(?:\s*of\s*\d+)?|details|list)\b',
    re.I,
)
_DOSE_RE = re.compile(
    r'(?P<dose>\d+(?:[.,]\d+)?\s*(?:-\s*\d+(?:[.,]\d+)?\s*)?'
    r'(?:mg|mng|mcg|µg|ug|g|gm|ml|mL|cc|iu|IU|units?|drops?|tabs?|tablets?|caps?|capsules?|puffs?|sachets?|%)'
    r'(?:\s*/\s*(?:kg|ml|tab))?)(?![A-Za-z])',
    re.I,
)
_FREQ_PATTERNS = [
    (r'\b(?:b\.?i\.?d|bd)\b', 'twice daily'),
    (r'\b(?:t\.?i\.?d|tds)\b', 'three times daily'),
    (r'\bq\.?i\.?d\b', 'four times daily'),
    (r'\b(?:s\.?i\.?d|o\.?d|q\.?d)\b', 'once daily'),
    (r'\bq\s*(\d+)\s*h(?:rs?|ours?)?\b', 'every {0} hours'),
    (r'\bevery\s+(\d+)\s*(?:h|hrs?|hours?)\b', 'every {0} hours'),
    (r'\b(?:once|one\s*time)\s*(?:a\s*|per\s*)?(?:d[ae]i?l[yi]|day)\b', 'once daily'),
    (r'\b(?:twice|two\s*times)\s*(?:a\s*|per\s*)?(?:d[ae]i?l[yi]|day)\b', 'twice daily'),
    (r'\b(?:thrice|three\s*times)\s*(?:a\s*|per\s*)?(?:d[ae]i?l[yi]|day)\b', 'three times daily'),
    (r'\b(\d)\s*(?:x|times)\s*(?:a\s+|per\s+)?(?:d[ae]i?l[yi]|day)\b', '{0} times daily'),
    (r'\b(?:d[ae]i?l[yi]|every\s*day|once\s*a\s*day)\b', 'once daily'),
    (r'\b(?:weekly|once\s+a\s+week)\b', 'once weekly'),
    (r'\bat\s+night\b|\bbedtime\b', 'at night'),
    (r'\b(?:prn|as\s+needed|when\s+required|if\s+needed)\b', 'as needed'),
    (r'\b(?:stat|single\s+dose|once\s+only)\b', 'single dose'),
]
_DURATION_RE = re.compile(r'(?:for|x|×)\s*(\d+)\s*(days?|weeks?|months?|d|wks?)\b', re.I)
_DURATION_UNITS = {'d': 'days', 'wk': 'weeks', 'wks': 'weeks'}
_GENERIC_KV_RE = re.compile(r'^(?P<key>[A-Za-z][A-Za-z0-9 ()/.%#\-]{0,34}?)\s*(?:[:=]|(?<=[A-Za-z])\.(?=\s*\d))\s*(?P<val>.+)$')
_STOP_LINE_RE = re.compile(r'^(signature|signed|sign|stamp|seal|authori[sz]ed)\b|[:\-_]\s*$', re.I)
_LAB_VALUE_RE = re.compile(r'^[<>≤≥~]?\s*\d+(?:[.,]\d+)?(?:\s*(?:[-–]|to)\s*\d+(?:[.,]\d+)?)?\s*[A-Za-z%/^°µ0-9.\s]{0,20}$')
_NOT_LAB_KEYS = re.compile(
    r'\b(tel|phone|mobile|cell|fax|contact|reg|registration|license|licence|id|no|number|invoice|'
    r'receipt|page|address|microchip|chip|serial|ref|mr|case|file|bill|amount|total|fee|price|'
    r'rs|pkr|time|signature|email|website|zip|postal)\b', re.I)
# OCR reads a capital I as l, but no name starts with a lowercase l + consonant ('lqbal', 'lvermectin').
_CAPITAL_I_RE = re.compile(r'\bl(?=[bcdfghjkmnpqrstvwxz])')
_BULLET_RE = re.compile(r'^\s*(?:[-•*·>]+|\(?\d{1,2}[.)]|\(?[a-z][.)])\s*', re.I)
# "Page 1 of 2" footers: never part of a field value (they used to end up in a Diagnosis).
_PAGE_MARKER_RE = re.compile(r'^page\s*\d+(?:\s*(?:of|/)\s*\d+)?$', re.I)
# Column headings of a prescription table ("Medicine   Dose   Frequency   Duration").
_TABLE_HEADER_WORDS = {'medicine', 'medicines', 'medication', 'medications', 'drug', 'drugs', 'name', 'dose',
                       'dosage', 'strength', 'frequency', 'freq', 'duration', 'route', 'qty', 'quantity',
                       'instructions', 'directions', 'timing', 'remarks'}
_DOSING_COLUMN_WORDS = {'dose', 'dosage', 'strength', 'frequency', 'freq', 'duration', 'route', 'qty', 'quantity'}


def _clean_value(value):
    value = re.sub(r'\s+', ' ', value or '').strip()
    return value.strip(' :;,.-–|_*').strip()


def _clean_person(value):
    """Keep a person's name: cut credentials/extra columns, limit length."""
    value = _clean_value(re.split(r'\s{3,}|,|\(|\||\bphone\b|\btel\b|\bcontact\b', value, flags=re.I)[0])
    value = re.sub(r'\b(DVM|BVSc|BVMS|MRCVS|DVSc|MVSc|PhD|BVSC|D\.V\.M)\b\.?', '', value, flags=re.I)
    value = _clean_value(value)
    value = re.sub(r'^(dr)\.?\s*', 'Dr. ', value, flags=re.I)
    value = _CAPITAL_I_RE.sub('I', value)
    return value[:60] if re.search(r'[A-Za-z]{2}', value) else ''


def _normalize_species(value):
    low = value.lower()
    if re.search(r'\b(canine|dog|puppy|k9|k-9)\b', low):
        return 'Dog'
    if re.search(r'\b(feline|cat|kitten)\b', low):
        return 'Cat'
    for name in ('rabbit', 'bird', 'parrot', 'horse', 'cow', 'goat', 'hamster', 'guinea pig', 'turtle', 'fish', 'sheep'):
        if name in low:
            return name.title()
    word = _clean_value(value.split()[0]) if value.split() else ''
    return word.title() if word.isalpha() and len(word) <= 20 else ''


def _parse_weight(value):
    match = re.search(r'(\d+(?:[.,]\d+)?)\s*(kgs?|kilograms?|kilos?|g|gms?|grams?|[l1I]bs?|pounds?)?(?![A-Za-z])',
                      value, re.I)
    if not match:
        return None, None
    number = float(match.group(1).replace(',', '.'))
    unit = (match.group(2) or 'kg').lower()
    if re.match(r'[l1i]b|pound', unit):
        kg = number * 0.45359237
    elif unit in ('g', 'gm', 'gms', 'gram', 'grams'):
        kg = number / 1000.0
    else:
        kg = number
    if not 0.01 <= kg <= 1500:
        return None, None
    kg = round(kg, 2)
    original = match.group(0).strip()
    display = f'{kg:g} kg' if unit.startswith('k') or not match.group(2) else f'{kg:g} kg ({original})'
    return kg, display


def _parse_age(value):
    value = _clean_value(re.split(r'\s{3,}', value)[0])
    # "I month" / "lmonth": OCR reads a lone 1 before an age unit as I, l or |.
    fixed = re.sub(r'^[Il|](?=\s*(?:years?|yrs?|months?|mths?|mos?|weeks?|wks?|days?)\b)', '1', _fix_ocr_digits(value),
                   flags=re.I)
    match = re.search(r'(\d+(?:[.,]\d+)?)\s*(years?|yrs?|y|months?|mths?|mos?|m|weeks?|wks?|w|days?|d)\b\.?'
                      r'(?:\s*(?:and\s*)?(\d+)\s*(months?|mths?|mos?|m)\b)?', fixed, re.I)
    if not match:
        return value[:30] if re.search(r'\d', value) else ''
    units = {'y': 'years', 'yr': 'years', 'yrs': 'years', 'year': 'years', 'years': 'years',
             'm': 'months', 'mo': 'months', 'mos': 'months', 'mth': 'months', 'mths': 'months',
             'month': 'months', 'months': 'months', 'w': 'weeks', 'wk': 'weeks', 'wks': 'weeks',
             'week': 'weeks', 'weeks': 'weeks', 'd': 'days', 'day': 'days', 'days': 'days'}
    n = match.group(1)
    unit = units.get(match.group(2).lower(), match.group(2))
    if n in ('1', '1.0'):
        unit = unit.rstrip('s')
    text = f'{n} {unit}'
    if match.group(3):
        text += f' {match.group(3)} months'
    return text


def _parse_frequency(text):
    for pattern, label in _FREQ_PATTERNS:
        match = re.search(pattern, text, re.I)
        if match:
            return label.format(*match.groups()) if match.groups() else label
    return None


def _parse_medication(line):
    """Parse 'Amoxicillin 250 mg - twice daily for 7 days' into a dict."""
    line = _clean_value(_BULLET_RE.sub('', line))
    if not line or not re.search(r'[A-Za-z]{3}', line):
        return None
    med = {}
    dose = _DOSE_RE.search(_fix_ocr_digits(line))
    if dose:
        name = line[:dose.start()]
        # 'mng' is a frequent OCR misreading of 'mg'.
        med['dosage'] = re.sub(r'mng', 'mg', re.sub(r'\s+', ' ', dose.group('dose')).strip(), flags=re.I)
        rest = line[dose.end():]
    else:
        # No recognisable dose: name runs until the first frequency/duration word.
        split = re.search(r'\s[-–]\s|\b(once|twice|thrice|daily|every|bid|tid|qid|sid|q\d+h|for\s+\d+|x\s*\d+|prn)\b',
                          line, re.I)
        name = line[:split.start()] if split else line
        rest = line[split.start():] if split else ''
    name = _clean_value(re.sub(r'\b(tab|tabs|tablet|cap|caps|capsule|inj|injection|syp|syrup)\.?\s*$', '', name.strip(), flags=re.I))
    if not name or not re.search(r'[A-Za-z]{3}', name) or len(name) > 50:
        return None
    med['name'] = _CAPITAL_I_RE.sub('I', name)
    frequency = _parse_frequency(rest) or _parse_frequency(line)
    if frequency:
        med['frequency'] = frequency
    duration = _DURATION_RE.search(rest)
    if duration:
        unit = duration.group(2).lower()
        unit = _DURATION_UNITS.get(unit, unit if unit.endswith('s') else unit + 's')
        med['duration'] = f'{duration.group(1)} {unit}'
    return med


# "Rabies, given 20/12/2026": the date is dropped so its slashes don't split the list.
_VACC_DATE_RE = re.compile(
    r'[\s,;:(–-]*(?:\b(?:given|administered|done|dated?|next|due|on)\b[\s:]*)*'
    r'\b(?:\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b\s*\)?', re.I)


def _split_list(value):
    items = re.split(r'\s*(?:,|;|/|\band\b|\s{3,}|•)\s*', value)
    return [_clean_value(_BULLET_RE.sub('', it)) for it in items if _clean_value(it)]


def _is_section_header(line):
    """Return the section field when a line is just a heading like 'Medications / Rx'."""
    stripped = _clean_value(line)
    if not stripped or len(stripped) > 45:
        return None
    rest = _SECTION_HEADER_WORDS.sub('', stripped)
    if re.sub(r'[\s/&,:\-–.()]+|\band\b|\bof\b|\bthe\b', '', rest, flags=re.I):
        return None
    low = stripped.lower()
    if re.search(r'vaccin|immuni', low):
        return 'vaccinations'
    if re.search(r'lab|test|blood|investigation|result|finding', low):
        return 'lab_results'
    if re.search(r'medic|prescri|treatment|drug|\brx\b', low):
        return 'medications'
    return None


def _is_med_table_header(line):
    """True for the column headings of a prescription table, which are not a medication."""
    if re.search(r'\d', line):
        return False
    words = [w.lower() for w in re.findall(r'[A-Za-z]+', line)]
    hits = [w for w in words if w in _TABLE_HEADER_WORDS]
    return len(hits) >= 2 and 2 * len(hits) >= len(words) and any(w in _DOSING_COLUMN_WORDS for w in hits)


def _split_labelled(line):
    """Split a line into [(field, label, value), ...] using known labels."""
    found = []
    for match in _LABEL_RE.finditer(line):
        label = _label_key(match.group('label'))
        sep = match.group('sep') or ''
        prefix = line[:match.start()]
        at_start = not prefix.strip() or prefix.endswith('   ')
        # "Symptoms. Itching" - a full stop only counts as a separator at the
        # start of a line/column; mid-sentence it is just punctuation.
        has_sep = bool(sep) and (sep != '.' or at_start)
        if not has_sep:
            # Only accept colon-less labels at the start of a line/column.
            if not (at_start and label in _NO_COLON_KEYS):
                continue
        if found and match.start() < found[-1][1].end():
            continue
        found.append((_LABEL_LOOKUP.get(label), match))
    result = []
    for i, (field, match) in enumerate(found):
        end = found[i + 1][1].start() if i + 1 < len(found) else len(line)
        result.append((field, match.group('label'), line[match.end():end]))
    prefix = line[:found[0][1].start()] if found else line
    return result, prefix


def extract_structured(lines, month_first=False):
    """Rule-based extraction of vet-report fields from ordered OCR lines."""
    data = {}
    medications, vaccinations, lab_results = [], [], {}
    section = None
    continuation = None  # text field whose value may continue on the next lines
    all_text = '\n'.join(lines)

    def set_once(key, value):
        if value and key not in data:
            data[key] = value

    def add_medication(text):
        med = _parse_medication(text)
        if med and not any(m['name'].lower() == med['name'].lower() for m in medications):
            medications.append(med)

    def add_vaccines(text):
        for item in _split_list(_VACC_DATE_RE.sub(', ', text)):
            if re.search(r'[A-Za-z]{2}', item) and len(item) <= 50 and item.lower() not in [v.lower() for v in vaccinations]:
                vaccinations.append(item)

    def add_lab(key, value):
        key, value = _clean_value(key), _clean_value(value).replace('×', 'x')
        if key and value and len(key) <= 35 and key not in lab_results:
            lab_results[key] = value

    def handle_field(field, value):
        nonlocal section, continuation
        value = _clean_value(value)
        if field in _SECTION_FIELDS:
            section = field
            if value:
                if field == 'medications':
                    for part in re.split(r'\s*;\s*|\s{3,}', value):
                        doses = list(_DOSE_RE.finditer(part))
                        if len(doses) > 1:
                            for sub in re.split(r'\s*,\s*', part):
                                add_medication(sub)
                        else:
                            add_medication(part)
                elif field == 'vaccinations':
                    add_vaccines(value)
                else:
                    kv = _GENERIC_KV_RE.match(value)
                    if kv:
                        add_lab(kv.group('key'), kv.group('val'))
            return
        section = None
        if not value:
            continuation = field if field in _TEXT_FIELDS else ('__pending__', field)
            return
        if field == 'pet_name':
            name = _clean_value(re.split(r'\s{3,}|,|\(', value)[0])
            words = [w for w in name.split() if re.search(r'[A-Za-z]', w)][:3]
            set_once('pet_name', ' '.join(words).title() if name.isupper() or name.islower() else ' '.join(words))
        elif field == 'species_breed':
            parts = re.split(r'\s*[/,|]\s*|\s+-\s+', value, maxsplit=1)
            species = _normalize_species(parts[0])
            set_once('species', species)
            if len(parts) > 1:
                set_once('breed', _clean_value(parts[1])[:50])
        elif field == 'species':
            set_once('species', _normalize_species(value))
        elif field == 'breed':
            set_once('breed', _clean_value(re.split(r'\s{3,}', value)[0])[:50])
        elif field == 'age':
            set_once('age', _parse_age(value))
        elif field == 'sex':
            low = value.lower()
            sex = 'Male' if re.match(r'(m\b|male|tom|intact male|neutered)', low) else \
                'Female' if re.match(r'(f\b|female|queen|spayed)', low) else ''
            set_once('sex', sex)
        elif field == 'weight':
            kg, display = _parse_weight(value)
            if kg is not None and 'weight_kg' not in data:
                data['weight_kg'] = kg
                data['weight'] = display
        elif field == 'owner_name':
            set_once('owner_name', _clean_person(value))
        elif field == 'vet_name':
            set_once('vet_name', _clean_person(value))
        elif field == 'clinic_name':
            set_once('clinic_name', _clean_value(re.split(r'\s{3,}|\|', value)[0])[:80])
        elif field in ('visit_date', 'follow_up_date'):
            iso = parse_date(value, month_first)
            if iso:
                set_once(field, iso)
            elif field == 'follow_up_date':
                set_once('follow_up', value[:80])
        elif field in _TEXT_FIELDS:
            if field in data:
                data[field] = f'{data[field]}; {value}'[:500]
            else:
                data[field] = value[:500]
            continuation = field

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        if _PAGE_MARKER_RE.match(_clean_value(line)):
            continuation = None
            continue
        header = _is_section_header(line)
        if header:
            section, continuation = header, None
            continue
        if _is_med_table_header(line):
            section, continuation = 'medications', None
            continue
        labelled, prefix = _split_labelled(line)
        if labelled:
            # A label whose value was empty on the previous line takes this one.
            pending_field = continuation[1] if isinstance(continuation, tuple) else None
            if pending_field and _clean_value(prefix):
                handle_field(pending_field, prefix)
            continuation = None
            for field, _label, value in labelled:
                handle_field(field, value)
            continue

        if isinstance(continuation, tuple):
            handle_field(continuation[1], line)
            continue

        kv = _GENERIC_KV_RE.match(line)
        if section == 'medications':
            if kv and not _DOSE_RE.search(kv.group('key')):
                add_medication(f"{kv.group('key')} {kv.group('val')}")
            else:
                add_medication(line)
            continue
        if section == 'vaccinations':
            if kv:
                add_vaccines(kv.group('key'))
            else:
                add_vaccines(line)
            continue
        if kv:
            key, val = kv.group('key'), _clean_value(kv.group('val'))
            continuation = None
            if _NOT_LAB_KEYS.search(key):
                continue
            if section == 'lab_results' or _LAB_VALUE_RE.match(_fix_ocr_digits(val)):
                add_lab(key, val)
            continue
        if continuation in _TEXT_FIELDS and len(line) > 3 and not _DOSE_RE.search(line) \
                and not _STOP_LINE_RE.search(line):
            # A label on its own line ("Diagnosis:") leaves no value yet, so this line starts it.
            data[continuation] = (f'{data[continuation]} {line}' if continuation in data else line)[:500]
            continue
        continuation = None
        if section == 'lab_results':
            match = re.match(r'^([A-Za-z][A-Za-z ()/%\-]{1,30}?)\s+([<>]?\d+(?:[.,]\d+)?\s*\S*)$', line)
            if match:
                add_lab(match.group(1), match.group(2))
            continue
        # Outside a section, a line like "Carprofen 75 mg BID" is still a medication.
        dose = _DOSE_RE.search(line)
        if dose and re.match(r'^\s*(?:[-•*]|\d{1,2}[.)])?\s*[A-Za-z]{3}', line) and _parse_frequency(line):
            add_medication(line)

    # Fallbacks for fields that weren't labelled.
    if 'vet_name' not in data:
        match = re.search(r'\bDr\.?\s+[A-Z][a-zA-Z.\-]+(?:\s+[A-Z][a-zA-Z\-]+){0,2}', all_text)
        if match:
            data['vet_name'] = _clean_person(match.group(0))
            if not data['vet_name']:
                del data['vet_name']
    if 'clinic_name' not in data:
        for line in lines[:6]:
            if re.search(r'\b(clinic|hospital|veterinary|vet\s*care|animal\s*care|pet\s*care|vet\s*cent(?:re|er)|'
                         r'animal\s*cent(?:re|er)|polyclinic|surgery)\b', line, re.I) \
                    and not re.search(r'\b(report|certificate|record|examination|page|form|invoice|summary)\b', line, re.I) \
                    and not _split_labelled(line)[0]:
                data['clinic_name'] = _clean_value(re.split(r'\s{3,}|\|', line)[0])[:80]
                break
    if 'visit_date' not in data:
        follow = data.get('follow_up_date')
        for line in lines:
            if re.search(r'follow|next|recheck|due|revisit|birth|dob', line, re.I):
                continue
            iso = parse_date(line, month_first)
            if iso and iso != follow:
                data['visit_date'] = iso
                break
    if 'species' not in data:
        low = all_text.lower()
        dog_hits = len(re.findall(r'\b(canine|dog|puppy)\b', low))
        cat_hits = len(re.findall(r'\b(feline|cat|kitten)\b', low))
        if dog_hits and dog_hits >= 2 * cat_hits:
            data['species'] = 'Dog'
        elif cat_hits and cat_hits >= 2 * dog_hits:
            data['species'] = 'Cat'

    if medications:
        data['medications'] = medications
    if vaccinations:
        data['vaccinations'] = vaccinations
    if lab_results:
        data['lab_results'] = lab_results
    return {k: v for k, v in data.items() if v not in (None, '', [], {})}


def _pretty_date(iso):
    try:
        return datetime.date.fromisoformat(iso).strftime('%d %B %Y').lstrip('0')
    except Exception:
        return iso


def build_summary(data, line_count):
    """2–4 sentence plain-English summary assembled from structured fields."""
    sentences = []
    pet = data.get('pet_name') or 'The pet'
    descriptors = []
    if data.get('breed') or data.get('species'):
        descriptors.append(' '.join(filter(None, [data.get('breed'), (data.get('species') or '').lower()])).strip())
    if data.get('age'):
        descriptors.append(data['age'])
    if data.get('weight_kg') is not None:
        descriptors.append(f"{data['weight_kg']:g} kg")
    subject = f"{pet} ({', '.join(descriptors)})" if descriptors else pet
    visit = []
    if data.get('vet_name'):
        visit.append(f"by {data['vet_name']}")
    if data.get('clinic_name'):
        visit.append(f"at {data['clinic_name']}")
    if data.get('visit_date'):
        visit.append(f"on {_pretty_date(data['visit_date'])}")
    if visit or descriptors or data.get('pet_name'):
        sentences.append(f"{subject} was seen {' '.join(visit)}." if visit else f"Medical record for {subject}.")
    if data.get('diagnosis'):
        sentence = f"Diagnosis: {data['diagnosis'].rstrip('.')}"
        if data.get('symptoms'):
            sentence += f" (presented with {data['symptoms'].rstrip('.').lower()})"
        sentences.append(sentence + '.')
    elif data.get('symptoms'):
        sentences.append(f"Presented with {data['symptoms'].rstrip('.').lower()}.")
    treatment = []
    meds = data.get('medications') or []
    if meds:
        names = [m['name'] + (f" {m['dosage']}" if m.get('dosage') else '') for m in meds[:4]]
        more = f' and {len(meds) - 4} more' if len(meds) > 4 else ''
        treatment.append(f"prescribed {', '.join(names)}{more}")
    if data.get('vaccinations'):
        treatment.append(f"vaccinated against {', '.join(data['vaccinations'][:5])}")
    if treatment:
        joined = ' and '.join(treatment)
        sentences.append(joined[0].upper() + joined[1:] + '.')
    if data.get('follow_up_date'):
        sentences.append(f"Follow-up is due on {_pretty_date(data['follow_up_date'])}.")
    elif data.get('lab_results'):
        sentences.append(f"{len(data['lab_results'])} lab result(s) were recorded.")
    if not sentences:
        return (f'Document processed: {line_count} line(s) of text were extracted, but no standard '
                'veterinary report fields were recognised. Please review the raw text.')
    return ' '.join(sentences[:4])


@app.route('/ocr/extract', methods=['POST'])
def ocr_extract():
    """OCR a veterinary report (image or PDF) and return text + structured fields."""
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    # Accepts the upload as 'file' (backend) or 'document'.
    file = request.files.get('file') or request.files.get('document')
    if not file or file.filename == '':
        return error_response('no_file', 'No document provided.', 400, code='NO_FILE')

    file_bytes, read_err = read_upload_bytes(file, 'document')
    if read_err:
        return read_err

    mimetype = (file.mimetype or '').lower()
    is_pdf = file_bytes[:1024].lstrip().startswith(b'%PDF') or mimetype == 'application/pdf' \
        or file.filename.lower().endswith('.pdf')
    # Optional date order hint from the backend: 'mdy' (US) reads 03/04/2026 as
    # 4 March. Anything else keeps day first, with the same cache key as before.
    date_order = str(request.form.get('date_order') or request.args.get('date_order') or '').strip().lower()
    month_first = date_order == 'mdy'
    scope = f'ocr:{"pdf" if is_pdf else "image"}' + (':mdy' if month_first else '')
    return cached_prediction(
        scope, file_bytes, lambda: _compute_ocr(file_bytes, is_pdf, month_first),
    )


def _compute_ocr(file_bytes, is_pdf, month_first=False):
    """Success payload dict, or an error response (never cached)."""
    load_error = ensure_ocr_engine()
    if load_error or ocr_engine is None:
        return model_unavailable_response('OCR engine is not available. Check server logs.', 'ocr')

    truncated = False
    try:
        if is_pdf:
            jobs, truncated = _extract_pdf_pages(file_bytes)
        else:
            # Huge JPEGs are decoded at reduced scale; _prepare_ocr_image caps at OCR_MAX_DIM.
            jobs = [('image', decode_image_rgb(file_bytes, max_dim=OCR_MAX_DIM))]
    except ValueError as exc:
        return error_response('invalid_input', str(exc), 400, code='INVALID_INPUT')

    def _run_ocr_jobs():
        pages = []
        for kind, payload in jobs:
            if kind == 'text':
                pages.append({'lines': payload, 'confidence': 1.0, 'source': 'text_layer'})
            else:
                lines, conf = _ocr_image(payload)
                pages.append({'lines': lines, 'confidence': conf, 'source': 'ocr'})
        return pages

    try:
        pages, timeout_err = run_with_timeout(_run_ocr_jobs, OCR_TIMEOUT_SECONDS, 'ocr')
        if timeout_err:
            return timeout_err
    except Exception:
        return internal_error_response('OCR', 'OCR failed to process the document.')

    all_lines = [ln for page in pages for ln in page['lines']]
    text = '\n\n'.join('\n'.join(page['lines']) for page in pages if page['lines']).strip()
    if _alnum_count(text) < 4:
        return error_response('no_text', 'No readable text was found in the document. Try a clearer, '
                              'well-lit photo or a higher-quality scan.', 422, code='NO_TEXT')

    weights = [max(_alnum_count('\n'.join(p['lines'])), 1) for p in pages if p['lines']]
    confs = [p['confidence'] for p in pages if p['lines']]
    confidence = round(sum(c * w for c, w in zip(confs, weights)) / sum(weights), 4)
    try:
        structured = extract_structured(all_lines, month_first)
        summary = build_summary(structured, len(all_lines))
    except Exception:
        return internal_error_response('OCR', 'Failed to parse the extracted text.')
    return {
        'text': text,
        'structured': structured,
        'summary': summary,
        'confidence': confidence,
        'pages': len(pages),
        'page_sources': [p['source'] for p in pages],
        'truncated_pages': truncated,
    }


# ─── Background warm-up ──────────────────────────────────────────────────────
# Loads every model and runs one throwaway inference through each, so the first
# real request doesn't pay for model loading, TF graph tracing, YOLO predictor
# setup or ONNX session initialisation. It runs in a daemon thread (startup and
# /health are never blocked) and uses the same per-model load/inference locks
# as requests, so a request that arrives mid-warm-up simply waits for, or
# shares, the model being prepared. Failures are logged and shown in /health;
# they never stop the service (the lazy loaders retry on the next request).
_warmup_lock = Lock()
_warmup_state = {'state': 'disabled' if not WARMUP_ENABLED else 'pending', 'steps': {}}
_warmup_thread = None


def warmup_status():
    with _warmup_lock:
        return {**_warmup_state, 'steps': {k: dict(v) for k, v in _warmup_state['steps'].items()}}


def _warm_yolo(loader, key, get_model):
    err = loader()
    model = get_model()
    if model is None:
        raise RuntimeError(err or f'{key} model unavailable')
    dummy = Image.new('RGB', (IMAGE_MAX_DIM, IMAGE_MAX_DIM), (127, 127, 127))
    with inference_lock(key):
        model(dummy, verbose=False)


def _warm_ocr():
    err = ensure_ocr_engine()
    if ocr_engine is None:
        raise RuntimeError(err or 'OCR engine unavailable')
    from PIL import ImageDraw, ImageFont
    canvas = Image.new('RGB', (900, 160), (255, 255, 255))
    try:
        font = ImageFont.load_default(size=48)
    except TypeError:  # Pillow < 10.1
        font = ImageFont.load_default()
    ImageDraw.Draw(canvas).text((20, 50), 'Warm up 2026 Rx 5 mg', fill=(0, 0, 0), font=font)
    with inference_lock('ocr'):
        _ocr_image(canvas)


def _warm_emotion():
    for pet_type in ('cat', 'dog'):
        err = ensure_emotion_assets(pet_type)
        if err:
            raise RuntimeError(err)
    # Exercise the decode path too (libsndfile + soxr resampler initialisation).
    buf = BytesIO()
    rng = np.random.default_rng(0)
    sf.write(buf, (rng.standard_normal(44100) * 0.05).astype(np.float32), 44100, format='WAV')
    waveform = preprocess_audio_for_yamnet(buf.getvalue(), 'warmup.wav')
    with inference_lock('yamnet'):
        if audio_classifier_model is not None:
            classify_audio_species(waveform)
        predict_from_waveform(waveform, cat_rf_model, 'cat')
        predict_from_waveform(waveform, dog_rf_model, 'dog')


def _run_warmup():
    steps = [
        ('cat_dog_detection', lambda: _warm_yolo(_load_detection_model, 'cat_dog_detection', lambda: cat_dog_detection_model)),
        ('breed', lambda: _warm_yolo(_load_breed_model, 'breed', lambda: pet_breed_model)),
        ('eye_cat', lambda: _warm_yolo(lambda: _load_eye_disease_model('cat'), 'eye_cat', lambda: cat_eye_disease_model)),
        ('eye_dog', lambda: _warm_yolo(lambda: _load_eye_disease_model('dog'), 'eye_dog', lambda: dog_eye_disease_model)),
        ('ocr', _warm_ocr),
        ('emotion', _warm_emotion),
    ]
    started = time.time()
    with _warmup_lock:
        _warmup_state.update(state='running', started_at=datetime.datetime.utcnow().isoformat() + 'Z')
    log.info('[Warmup] started')
    for name, fn in steps:
        t0 = time.perf_counter()
        entry = {'ok': True, 'seconds': None}
        try:
            fn()
        except Exception as exc:
            entry = {'ok': False, 'error': str(exc)[:300]}
            log.warning('[Warmup] %s failed: %s', name, exc)
        entry['seconds'] = round(time.perf_counter() - t0, 2)
        with _warmup_lock:
            _warmup_state['steps'][name] = entry
        log.info('[Warmup] %s ready=%s in %.2fs', name, entry['ok'], entry['seconds'])
    with _warmup_lock:
        _warmup_state.update(state='done', seconds=round(time.time() - started, 2),
                             finished_at=datetime.datetime.utcnow().isoformat() + 'Z')
    log.info('[Warmup] finished in %.1fs', time.time() - started)


def start_warmup():
    """Start the background warm-up once per process (no-op if disabled/started)."""
    global _warmup_thread
    if not WARMUP_ENABLED:
        return
    with _warmup_lock:
        if _warmup_thread is not None:
            return
        _warmup_thread = Thread(target=_run_warmup, name='model-warmup', daemon=True)
    _warmup_thread.start()


@app.before_request
def _start_warmup_on_first_request():
    # Under a WSGI server (gunicorn) `__main__` never runs, so the first request
    # in each worker kicks off warm-up instead. Cheap after the first call.
    if WARMUP_ENABLED and _warmup_thread is None:
        start_warmup()


# ─── Run ─────────────────────────────────────────────────────────────────────
# Development: `python app.py` (PORT env, default 5001).
# Production (Linux): serve `app:app` with gunicorn, e.g.
#   gunicorn -w 1 --threads 4 --timeout 120 -b 0.0.0.0:$PORT app:app
# Use one worker (each worker loads its own copy of every model) and keep
# --timeout above OCR_TIMEOUT_SECONDS so gunicorn doesn't kill slow OCR jobs.
if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5001))
    print('\nAnimal Rescue AI Services')
    print(f'Running on http://localhost:{port}\n')
    start_warmup()
    app.run(host='0.0.0.0', port=port, debug=False, use_reloader=False)
