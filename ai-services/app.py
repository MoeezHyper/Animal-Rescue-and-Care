import json
import os
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from io import BytesIO
from threading import Lock

# ── Load .env and apply TFHUB_CACHE_DIR BEFORE importing tensorflow_hub ───────
# TFHub reads the cache directory at import time; setting the var after import
# has no effect and leads to stale/corrupt Temp-folder cache being used.
from dotenv import load_dotenv
load_dotenv()

_tfhub_cache = os.environ.get('TFHUB_CACHE_DIR')
if _tfhub_cache:
    _tfhub_cache = os.path.abspath(_tfhub_cache)
    os.makedirs(_tfhub_cache, exist_ok=True)
    os.environ['TFHUB_CACHE_DIR'] = _tfhub_cache
    print(f'TFHub cache directory set to: {_tfhub_cache}')
# ─────────────────────────────────────────────────────────────────────────────

import joblib
import librosa
import numpy as np
import tensorflow as tf
import tensorflow_hub as hub
from flask import Flask, request, jsonify
from flask_cors import CORS
from PIL import Image
from ultralytics import YOLO
from werkzeug.exceptions import RequestEntityTooLarge

try:
    import imageio_ffmpeg
except Exception:
    imageio_ffmpeg = None

app = Flask(__name__)
CORS(app)
MAX_UPLOAD_MB = int(os.environ.get('MAX_UPLOAD_MB', 20))
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
INFERENCE_TIMEOUT_SECONDS = int(os.environ.get('INFERENCE_TIMEOUT_SECONDS', 20))
IMAGE_MAX_DIM = int(os.environ.get('IMAGE_MAX_DIM', 640))
app.config['MAX_CONTENT_LENGTH'] = MAX_UPLOAD_BYTES

CAT_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_emotion_model.pkl')
DOG_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'dog_emotion_model.pkl')
AUDIO_CLASSIFIER_PATH = os.path.join(os.path.dirname(__file__), 'models', 'audio_classifier.keras')
CAT_EYE_DISEASE_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_eyes_disease.pt')
CAT_EYE_DISEASE_CLASSES = ['Cataracts', 'Conjunctivitis', 'Corneal_Ulcer', 'Glaucoma', 'Healthy', 'Uveitis']
DOG_EYE_DISEASE_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'dog_eyes_disease.pt')
DOG_EYE_DISEASE_CLASSES = ['cataract', 'cherry eye', 'conjunctivitis', 'glaucoma', 'iris atrophy']
CAT_DOG_DETECTION_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_dog_detection.pt')
PET_BREED_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'pet_breed.pt')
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
BREED_CONFIDENCE_THRESHOLD = 0.50
YAMNET_HANDLE = 'https://tfhub.dev/google/yamnet/1'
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
_LABELS_JSON_PATH = os.path.join(os.path.dirname(__file__), 'models', 'labels.json')
try:
    with open(_LABELS_JSON_PATH) as _lf:
        _raw_labels = json.load(_lf)
    if isinstance(_raw_labels, list):
        AUDIO_CLASSIFIER_LABELS = {i: lbl for i, lbl in enumerate(_raw_labels)}
    elif isinstance(_raw_labels, dict):
        AUDIO_CLASSIFIER_LABELS = {int(k): v for k, v in _raw_labels.items()}
    else:
        raise ValueError('Unexpected labels.json format.')
    print(f'Loaded classifier labels from labels.json: {AUDIO_CLASSIFIER_LABELS}')
except FileNotFoundError:
    AUDIO_CLASSIFIER_LABELS = {0: 'cat', 1: 'dog', 2: 'none'}
    print('Warning: models/labels.json not found — using hardcoded label order.')
except Exception as _lbl_err:
    AUDIO_CLASSIFIER_LABELS = {0: 'cat', 1: 'dog', 2: 'none'}
    print(f'Warning: Failed to load labels.json ({_lbl_err}) — using hardcoded fallback.')

# Keras compat: Dense layers saved with Keras >= 3.1 include a 'quantization_config'
# field that older TF 2.16 Keras 3 doesn't recognise. Patch __init__ to accept and
# discard that kwarg so model loading succeeds without touching any internal paths.
try:
    _orig_dense_init = tf.keras.layers.Dense.__init__

    def _compat_dense_init(self, *args, quantization_config=None, **kwargs):
        _orig_dense_init(self, *args, **kwargs)

    tf.keras.layers.Dense.__init__ = _compat_dense_init
    print('Keras Dense compatibility patch applied (quantization_config ignored).')
except Exception as _patch_err:
    print(f'Note: Dense patch skipped ({_patch_err}).')


cat_rf_model = None
dog_rf_model = None
yamnet_model = None
audio_classifier_model = None
cat_eye_disease_model = None
dog_eye_disease_model = None
cat_dog_detection_model = None
pet_breed_model = None
model_load_error = None
model_inference_lock = Lock()
model_load_lock = Lock()


def error_response(error, message, status, details=None, code=None, extra=None):
    payload = {
        'error': error,
        'message': message,
        'details': details,
        'code': code,
    }
    if extra:
        payload.update(extra)
    return jsonify(payload), status


@app.errorhandler(RequestEntityTooLarge)
def handle_request_too_large(_exc):
    return error_response(
        error='upload_too_large',
        message=f'Upload exceeds {MAX_UPLOAD_MB} MB limit.',
        status=413,
        code='UPLOAD_TOO_LARGE',
    )


def enforce_request_size_limit():
    if request.content_length is not None and request.content_length > MAX_UPLOAD_BYTES:
        return error_response(
            error='upload_too_large',
            message=f'Upload exceeds {MAX_UPLOAD_MB} MB limit.',
            status=413,
            code='UPLOAD_TOO_LARGE',
        )
    return None


def read_limited_file(file_storage, max_bytes):
    total = 0
    chunks = []
    while True:
        chunk = file_storage.stream.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            return None, error_response(
                error='upload_too_large',
                message=f'File exceeds {MAX_UPLOAD_MB} MB limit.',
                status=413,
                code='UPLOAD_TOO_LARGE',
            )
        chunks.append(chunk)
    return b''.join(chunks), None


def run_with_timeout(fn, timeout_seconds):
    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(fn)
        try:
            return future.result(timeout=timeout_seconds), None
        except TimeoutError:
            return None, error_response(
                error='inference_timeout',
                message='Inference timed out. Please try again with a clearer file.',
                status=504,
                code='INFERENCE_TIMEOUT',
            )


def normalize_image_to_temp(image_bytes):
    try:
        image = Image.open(BytesIO(image_bytes))
        image = image.convert('RGB')
    except Exception as exc:
        raise ValueError(f'Invalid image file: {exc}')

    width, height = image.size
    max_dim = max(width, height)
    if max_dim > IMAGE_MAX_DIM:
        scale = IMAGE_MAX_DIM / max_dim
        new_size = (max(1, int(width * scale)), max(1, int(height * scale)))
        image = image.resize(new_size, Image.LANCZOS)

    temp_path = None
    with tempfile.NamedTemporaryFile(delete=False, suffix='.jpg') as tmp:
        temp_path = tmp.name
        image.save(temp_path, format='JPEG', quality=90)

    return temp_path


def _load_yamnet():
    global yamnet_model, model_load_error
    if yamnet_model is not None:
        return None
    try:
        yamnet_model = hub.load(YAMNET_HANDLE)
        print('YAMNet loaded successfully.')
        model_load_error = None
        return None
    except Exception as exc:
        model_load_error = str(exc)
        print(f'Failed to load YAMNet: {model_load_error}')
        return model_load_error


def _load_emotion_model(pet_type):
    global cat_rf_model, dog_rf_model, model_load_error
    if pet_type == 'cat':
        if cat_rf_model is not None:
            return None
        if not os.path.exists(CAT_MODEL_PATH):
            model_load_error = f'Cat emotion model not found at {CAT_MODEL_PATH}'
            print(model_load_error)
            return model_load_error
        cat_rf_model = joblib.load(CAT_MODEL_PATH)
        print('Cat emotion model loaded successfully.')
        return None

    if pet_type == 'dog':
        if dog_rf_model is not None:
            return None
        if not os.path.exists(DOG_MODEL_PATH):
            model_load_error = f'Dog emotion model not found at {DOG_MODEL_PATH}'
            print(model_load_error)
            return model_load_error
        dog_rf_model = joblib.load(DOG_MODEL_PATH)
        print('Dog emotion model loaded successfully.')
        return None

    return f'Unknown pet type: {pet_type}'


def _load_audio_classifier():
    global audio_classifier_model
    if audio_classifier_model is not None:
        return None
    if not os.path.exists(AUDIO_CLASSIFIER_PATH):
        print(f'Warning: audio_classifier.keras not found at {AUDIO_CLASSIFIER_PATH}. Species gate disabled.')
        return None

    clf_loaded = False
    try:
        audio_classifier_model = tf.keras.models.load_model(AUDIO_CLASSIFIER_PATH, compile=False)
        clf_loaded = True
    except Exception:
        pass

    if not clf_loaded:
        try:
            audio_classifier_model = tf.saved_model.load(AUDIO_CLASSIFIER_PATH)
            clf_loaded = True
        except Exception:
            pass

    if clf_loaded:
        print('Audio classifier loaded successfully - species gate ACTIVE.')
    else:
        print('Warning: All classifier loading strategies failed. Species gate disabled.')
    return None


def _load_eye_disease_models():
    global cat_eye_disease_model, dog_eye_disease_model
    if cat_eye_disease_model is None and os.path.exists(CAT_EYE_DISEASE_MODEL_PATH):
        cat_eye_disease_model = YOLO(CAT_EYE_DISEASE_MODEL_PATH)
        print('Cat eye disease YOLOv8 model loaded successfully.')
    if dog_eye_disease_model is None and os.path.exists(DOG_EYE_DISEASE_MODEL_PATH):
        dog_eye_disease_model = YOLO(DOG_EYE_DISEASE_MODEL_PATH)
        print('Dog eye disease YOLOv8 model loaded successfully.')


def _load_detection_model():
    global cat_dog_detection_model
    if cat_dog_detection_model is not None:
        return None
    if os.path.exists(CAT_DOG_DETECTION_MODEL_PATH):
        cat_dog_detection_model = YOLO(CAT_DOG_DETECTION_MODEL_PATH)
        print('Cat/Dog detection YOLOv8 model loaded successfully.')
        return None
    print(f'Warning: cat_dog_detection.pt not found at {CAT_DOG_DETECTION_MODEL_PATH}.')
    return None


def _load_breed_model():
    global pet_breed_model
    if pet_breed_model is not None:
        return None
    if os.path.exists(PET_BREED_MODEL_PATH):
        pet_breed_model = YOLO(PET_BREED_MODEL_PATH)
        print('Pet breed YOLOv8 model loaded successfully.')
        return None
    return f'Pet breed model not found at {PET_BREED_MODEL_PATH}'


def ensure_emotion_assets(pet_type):
    with model_load_lock:
        err = _load_yamnet()
        if err:
            return err
        err = _load_emotion_model(pet_type)
        if err:
            return err
        _load_audio_classifier()
    return None


def ensure_eye_disease_assets():
    with model_load_lock:
        _load_detection_model()
        _load_eye_disease_models()
    return None


def ensure_breed_assets():
    with model_load_lock:
        err = _load_breed_model()
        if err:
            return err
    return None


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


def preprocess_audio_for_yamnet(audio_bytes, filename):
    """Load audio bytes and return the raw waveform (16 kHz mono float32).

    For m4a/mp4/aac files that librosa cannot decode directly, falls back to
    ffmpeg conversion via imageio-ffmpeg before loading.
    """
    suffix = os.path.splitext(filename or '')[-1] or '.wav'
    temp_path = None
    converted_path = None

    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            tmp.write(audio_bytes)

        try:
            waveform, _ = librosa.load(temp_path, sr=TARGET_SAMPLE_RATE, mono=True)
        except Exception as exc:
            audio_ext = suffix.lower()
            if audio_ext not in {'.m4a', '.mp4', '.aac'}:
                raise ValueError(f'Audio decoding failed: {exc}')
            if imageio_ffmpeg is None:
                raise ValueError(
                    'Audio decoding failed for m4a/mp4 input. Install imageio-ffmpeg in ai-services.'
                )

            converted_path = f'{temp_path}.wav'
            ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
            conversion = subprocess.run(
                [ffmpeg_exe, '-y', '-i', temp_path, '-ac', '1', '-ar', str(TARGET_SAMPLE_RATE), converted_path],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                check=False,
            )
            if conversion.returncode != 0 or not os.path.exists(converted_path):
                err_text = conversion.stderr.strip() if conversion.stderr else 'Unknown ffmpeg error'
                raise ValueError(f'Audio conversion failed: {err_text}')

            waveform, _ = librosa.load(converted_path, sr=TARGET_SAMPLE_RATE, mono=True)

        if waveform is None or waveform.size == 0:
            raise ValueError('Audio file is empty or unreadable.')

        return waveform.astype(np.float32)
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)
        if converted_path and os.path.exists(converted_path):
            os.remove(converted_path)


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

    print(f'[Classifier] detected={species} confidence={confidence:.3f} probs={dict(zip(AUDIO_CLASSIFIER_LABELS.values(), probs.tolist()))}')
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
    return jsonify({'status': 'OK', 'service': 'Animal Rescue AI Services'})


# ─── Emotion Detection ────────────────────────────────────────────────────────
def resolve_emotion_model(pet_type):
    return dog_rf_model if pet_type == 'dog' else cat_rf_model


def predict_emotion_for_pet(pet_type):
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    if 'file' not in request.files:
        return error_response('no_file', 'No audio file provided.', 400, code='NO_FILE')

    file = request.files['file']
    if not file or file.filename == '':
        return error_response('no_file', 'No valid audio file provided.', 400, code='NO_FILE')

    load_error = ensure_emotion_assets(pet_type)
    if load_error:
        return error_response(
            error='model_unavailable',
            message='Emotion model is not available. Check server logs.',
            status=500,
            details=load_error,
            code='MODEL_UNAVAILABLE',
        )

    active_model = resolve_emotion_model(pet_type)
    if model_load_error or active_model is None or yamnet_model is None:
        return error_response(
            error='model_unavailable',
            message='Emotion model is not available. Check server logs.',
            status=500,
            details=model_load_error,
            code='MODEL_UNAVAILABLE',
        )

    try:
        audio_bytes, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
        if size_err:
            return size_err
        if not audio_bytes:
            return error_response('empty_file', 'Audio file is empty.', 400, code='EMPTY_FILE')

        raw_waveform = preprocess_audio_for_yamnet(audio_bytes, file.filename)

        if audio_classifier_model is not None:
            with model_inference_lock:
                detected_species, classifier_confidence = classify_audio_species(raw_waveform)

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

                return jsonify({
                    'error': 'audio_mismatch',
                    'message': reason,
                    'details': None,
                    'code': 'AUDIO_MISMATCH',
                    'detected_species': detected_species,
                    'expected_species': pet_type,
                    'classifier_confidence': round(classifier_confidence, 6),
                }), 422

        with model_inference_lock:
            emotion, confidence, all_emotions = predict_from_waveform(raw_waveform, active_model, pet_type)

        return jsonify({
            'emotion': emotion,
            'confidence': round(confidence, 6),
            'all_emotions': all_emotions,
            'pet_type': pet_type,
            'advice': get_emotion_advice(emotion, pet_type),
        })
    except ValueError as exc:
        return error_response('invalid_input', str(exc), 400, code='INVALID_INPUT')
    except Exception as exc:
        return error_response('inference_failed', 'Emotion inference failed.', 500, details=str(exc), code='INFERENCE_FAILED')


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


def detect_species_from_image(image_path):
    """Run cat_dog_detection model on an image.

    Returns (species, confidence, timeout_error) where species is 'cat', 'dog', or None.
    Picks the detection with the highest confidence; returns None if < 40%.
    """
    if cat_dog_detection_model is None:
        return None, 0.0

    results, timeout_err = run_with_timeout(
        lambda: cat_dog_detection_model(image_path, verbose=False),
        INFERENCE_TIMEOUT_SECONDS,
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

    if best_conf < 0.40:
        return None, best_conf, None
    return best_cls, best_conf, None


@app.route('/predict/eye-disease/cat', methods=['POST'])
def predict_cat_eye_disease():
    """Cat eye disease detection using YOLOv8 (cat_eyes_disease.pt).

    Classes: Cataracts, Conjunctivitis, Corneal_Ulcer, Glaucoma, Healthy, Uveitis
    """
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    if 'file' not in request.files:
        return error_response('no_file', 'No image provided.', 400, code='NO_FILE')

    ensure_eye_disease_assets()

    if cat_eye_disease_model is None:
        return error_response('model_unavailable', 'Cat eye disease model is not loaded. Check server logs.', 500, code='MODEL_UNAVAILABLE')

    file = request.files['file']
    temp_path = None
    try:
        image_bytes, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
        if size_err:
            return size_err
        if not image_bytes:
            return error_response('empty_file', 'Image file is empty.', 400, code='EMPTY_FILE')

        temp_path = normalize_image_to_temp(image_bytes)

        detected_species, det_conf, timeout_err = detect_species_from_image(temp_path)
        if timeout_err:
            return timeout_err
        print(f'[CatEyeDisease] Species gate: detected={detected_species} conf={det_conf:.3f}')
        if detected_species is None:
            return error_response(
                error='image_mismatch',
                message='Not a valid cat or dog image. Please upload a clear photo of your cat\'s eye.',
                status=422,
                code='IMAGE_MISMATCH',
            )
        if detected_species != 'cat':
            return error_response(
                error='image_mismatch',
                message=f'This looks like a {detected_species} image. Please upload a cat eye photo in the cat section.',
                status=422,
                code='IMAGE_MISMATCH',
                extra={
                    'detected_species': detected_species,
                    'expected_species': 'cat',
                },
            )

        results, timeout_err = run_with_timeout(
            lambda: cat_eye_disease_model(temp_path, verbose=False),
            INFERENCE_TIMEOUT_SECONDS,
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
                cls_name = CAT_EYE_DISEASE_CLASSES[cls_id] if cls_id < len(CAT_EYE_DISEASE_CLASSES) else f'Class_{cls_id}'

                if cls_name not in all_detections or conf > all_detections[cls_name]:
                    all_detections[cls_name] = round(conf, 4)

                if conf > best_conf:
                    best_conf = conf
                    best_cls = cls_name

        if best_cls is None:
            best_cls = 'Healthy'
            best_conf = 0.5
            all_detections = {'Healthy': 0.5}

        for cls in CAT_EYE_DISEASE_CLASSES:
            if cls not in all_detections:
                all_detections[cls] = 0.0

        disease_display = best_cls.replace('_', ' ')
        print(f'[CatEyeDisease] detected={disease_display} confidence={best_conf:.3f} all={all_detections}')

        return jsonify({
            'disease': disease_display,
            'confidence': round(best_conf, 4),
            'all_diseases': all_detections,
            'severity': get_eye_severity(best_cls),
            'recommendation': get_eye_recommendation(best_cls),
        })
    except Exception as exc:
        print(f'[CatEyeDisease] Inference error: {exc}')
        return error_response('inference_failed', 'Eye disease inference failed.', 500, details=str(exc), code='INFERENCE_FAILED')
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/eye-disease/dog', methods=['POST'])
def predict_dog_eye_disease():
    """Dog eye disease detection using YOLOv8 (dog_eyes_disease.pt).

    Classes: cataract, cherry eye, conjunctivitis, glaucoma, iris atrophy
    """
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    if 'file' not in request.files:
        return error_response('no_file', 'No image provided.', 400, code='NO_FILE')

    ensure_eye_disease_assets()

    if dog_eye_disease_model is None:
        return error_response('model_unavailable', 'Dog eye disease model is not loaded. Check server logs.', 500, code='MODEL_UNAVAILABLE')

    file = request.files['file']
    temp_path = None
    try:
        image_bytes, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
        if size_err:
            return size_err
        if not image_bytes:
            return error_response('empty_file', 'Image file is empty.', 400, code='EMPTY_FILE')

        temp_path = normalize_image_to_temp(image_bytes)

        detected_species, det_conf, timeout_err = detect_species_from_image(temp_path)
        if timeout_err:
            return timeout_err
        print(f'[DogEyeDisease] Species gate: detected={detected_species} conf={det_conf:.3f}')
        if detected_species is None:
            return error_response(
                error='image_mismatch',
                message='Not a valid cat or dog image. Please upload a clear photo of your dog\'s eye.',
                status=422,
                code='IMAGE_MISMATCH',
            )
        if detected_species != 'dog':
            return error_response(
                error='image_mismatch',
                message=f'This looks like a {detected_species} image. Please upload a dog eye photo in the dog section.',
                status=422,
                code='IMAGE_MISMATCH',
                extra={
                    'detected_species': detected_species,
                    'expected_species': 'dog',
                },
            )

        results, timeout_err = run_with_timeout(
            lambda: dog_eye_disease_model(temp_path, verbose=False),
            INFERENCE_TIMEOUT_SECONDS,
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
                cls_name = DOG_EYE_DISEASE_CLASSES[cls_id] if cls_id < len(DOG_EYE_DISEASE_CLASSES) else f'Class_{cls_id}'

                if cls_name not in all_detections or conf > all_detections[cls_name]:
                    all_detections[cls_name] = round(conf, 4)

                if conf > best_conf:
                    best_conf = conf
                    best_cls = cls_name

        if best_cls is None or best_conf < 0.40:
            best_cls = 'Healthy'
            best_conf = 0.5
            all_detections['Healthy'] = 0.5

        for cls in DOG_EYE_DISEASE_CLASSES:
            if cls not in all_detections:
                all_detections[cls] = 0.0

        disease_display = best_cls.replace('_', ' ').title()
        print(f'[DogEyeDisease] detected={disease_display} confidence={best_conf:.3f} all={all_detections}')

        return jsonify({
            'disease': disease_display,
            'confidence': round(best_conf, 4),
            'all_diseases': all_detections,
            'severity': get_eye_severity(best_cls),
            'recommendation': get_eye_recommendation(best_cls),
        })
    except Exception as exc:
        print(f'[DogEyeDisease] Inference error: {exc}')
        return error_response('inference_failed', 'Eye disease inference failed.', 500, details=str(exc), code='INFERENCE_FAILED')
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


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


def _run_breed_inference(image_path, species_filter=None):
    """Run pet_breed.pt YOLOv8 inference and return a structured result dict.

    Args:
        image_path: Path to the uploaded image.
        species_filter: 'cat' or 'dog' to restrict results, or None for all.

    Returns a dict ready for JSON response, or raises RuntimeError on failure.
    """
    if pet_breed_model is None:
        raise RuntimeError('Pet breed model is not loaded. Check server logs.')

    results, timeout_err = run_with_timeout(
        lambda: pet_breed_model(image_path, verbose=False),
        INFERENCE_TIMEOUT_SECONDS,
    )
    if timeout_err:
        return {
            'error': 'inference_timeout',
            'message': 'Inference timed out. Please try again with a clearer file.',
            'details': None,
            'code': 'INFERENCE_TIMEOUT',
            'http_status': 504,
        }
    model_names = pet_breed_model.names if hasattr(pet_breed_model, 'names') and pet_breed_model.names else None

    all_detections = {}
    for r in results:
        boxes = r.boxes
        if boxes is None or len(boxes) == 0:
            continue
        for i in range(len(boxes)):
            cls_id = int(boxes.cls[i].item())
            conf = float(boxes.conf[i].item())
            if model_names:
                cls_name = model_names.get(cls_id, PET_BREED_CLASSES[cls_id] if cls_id < len(PET_BREED_CLASSES) else f'class_{cls_id}')
            else:
                cls_name = PET_BREED_CLASSES[cls_id] if cls_id < len(PET_BREED_CLASSES) else f'class_{cls_id}'

            if cls_name not in all_detections or conf > all_detections[cls_name]:
                all_detections[cls_name] = conf

    if species_filter:
        allowed = CAT_BREED_CLASSES if species_filter == 'cat' else DOG_BREED_CLASSES
        filtered = {k: v for k, v in all_detections.items() if k in allowed}
        if all_detections and not filtered:
            best_raw = max(all_detections, key=all_detections.get)
            actual_species = _detect_breed_species(best_raw)
            return {
                'error': 'species_mismatch',
                'message': f'This image appears to be a {actual_species}. Please upload a {species_filter} photo in the {species_filter} section.',
                'details': None,
                'code': 'SPECIES_MISMATCH',
                'detected_species': actual_species,
                'expected_species': species_filter,
            }
        all_detections = filtered

    if not all_detections:
        return {
            'error': 'no_detection',
            'message': 'Could not detect any pet breed in this image. Please upload a clear photo of your pet.',
            'details': None,
            'code': 'NO_DETECTION',
        }

    sorted_breeds = sorted(all_detections.items(), key=lambda x: x[1], reverse=True)
    best_raw, best_conf = sorted_breeds[0]

    if best_conf < BREED_CONFIDENCE_THRESHOLD:
        return {
            'error': 'low_confidence',
            'message': f'Breed detection confidence is too low ({best_conf * 100:.1f}%). Please upload a clearer photo of your pet.',
            'details': None,
            'code': 'LOW_CONFIDENCE',
            'confidence': round(best_conf, 4),
        }

    best_species = _detect_breed_species(best_raw)
    best_display = _format_breed_name(best_raw)

    top_breeds = [
        {
            'breed': _format_breed_name(raw_name),
            'confidence': round(conf, 4),
            'species': _detect_breed_species(raw_name).capitalize(),
        }
        for raw_name, conf in sorted_breeds[:5]
    ]

    print(f'[BreedDetection] species_filter={species_filter} detected={best_display} ({best_species}) confidence={best_conf:.3f}')

    return {
        'breed': best_display,
        'confidence': round(best_conf, 4),
        'species': best_species.capitalize(),
        'top_breeds': top_breeds,
    }


@app.route('/predict/breed/cat', methods=['POST'])
def predict_cat_breed():
    """Cat breed detection — only returns cat breed results."""
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    if 'file' not in request.files:
        return error_response('no_file', 'No image provided.', 400, code='NO_FILE')

    load_error = ensure_breed_assets()
    if load_error:
        return error_response('model_unavailable', 'Pet breed model is not loaded. Check server logs.', 500, details=load_error, code='MODEL_UNAVAILABLE')

    file = request.files['file']
    temp_path = None
    try:
        image_bytes, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
        if size_err:
            return size_err
        if not image_bytes:
            return error_response('empty_file', 'Image file is empty.', 400, code='EMPTY_FILE')

        temp_path = normalize_image_to_temp(image_bytes)

        result = _run_breed_inference(temp_path, species_filter='cat')

        if 'error' in result:
            status = result.pop('http_status', 422 if result['error'] == 'species_mismatch' else 400)
            return jsonify(result), status

        return jsonify(result)
    except Exception as exc:
        print(f'[CatBreed] Inference error: {exc}')
        return error_response('inference_failed', 'Breed inference failed.', 500, details=str(exc), code='INFERENCE_FAILED')
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/breed/dog', methods=['POST'])
def predict_dog_breed():
    """Dog breed detection — only returns dog breed results."""
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    if 'file' not in request.files:
        return error_response('no_file', 'No image provided.', 400, code='NO_FILE')

    load_error = ensure_breed_assets()
    if load_error:
        return error_response('model_unavailable', 'Pet breed model is not loaded. Check server logs.', 500, details=load_error, code='MODEL_UNAVAILABLE')

    file = request.files['file']
    temp_path = None
    try:
        image_bytes, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
        if size_err:
            return size_err
        if not image_bytes:
            return error_response('empty_file', 'Image file is empty.', 400, code='EMPTY_FILE')

        temp_path = normalize_image_to_temp(image_bytes)

        result = _run_breed_inference(temp_path, species_filter='dog')

        if 'error' in result:
            status = result.pop('http_status', 422 if result['error'] == 'species_mismatch' else 400)
            return jsonify(result), status

        return jsonify(result)
    except Exception as exc:
        print(f'[DogBreed] Inference error: {exc}')
        return error_response('inference_failed', 'Breed inference failed.', 500, details=str(exc), code='INFERENCE_FAILED')
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/breed', methods=['POST'])
def predict_breed():
    """Generic breed detection — returns best breed across all species."""
    size_error = enforce_request_size_limit()
    if size_error:
        return size_error

    if 'file' not in request.files:
        return error_response('no_file', 'No image provided.', 400, code='NO_FILE')

    load_error = ensure_breed_assets()
    if load_error:
        return error_response('model_unavailable', 'Pet breed model is not loaded. Check server logs.', 500, details=load_error, code='MODEL_UNAVAILABLE')

    file = request.files['file']
    temp_path = None
    try:
        image_bytes, size_err = read_limited_file(file, MAX_UPLOAD_BYTES)
        if size_err:
            return size_err
        if not image_bytes:
            return error_response('empty_file', 'Image file is empty.', 400, code='EMPTY_FILE')

        temp_path = normalize_image_to_temp(image_bytes)

        result = _run_breed_inference(temp_path, species_filter=None)

        if 'error' in result:
            status = result.pop('http_status', 400)
            return jsonify(result), status

        return jsonify(result)
    except Exception as exc:
        print(f'[Breed] Inference error: {exc}')
        return error_response('inference_failed', 'Breed inference failed.', 500, details=str(exc), code='INFERENCE_FAILED')
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


# ─── Run ─────────────────────────────────────────────────────────────────────
if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5001))
    print(f'\nAnimal Rescue AI Services')
    print(f'Running on http://localhost:{port}\n')
    app.run(host='0.0.0.0', port=port, debug=False, use_reloader=False)
