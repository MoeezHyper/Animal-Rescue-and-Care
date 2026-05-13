import json
import os
import random
import subprocess
import tempfile
from threading import Lock

import joblib
import librosa
import numpy as np
import tensorflow as tf
import tensorflow_hub as hub
from flask import Flask, request, jsonify
from flask_cors import CORS
from dotenv import load_dotenv
from PIL import Image
from ultralytics import YOLO

try:
    import imageio_ffmpeg
except Exception:
    imageio_ffmpeg = None

load_dotenv()

app = Flask(__name__)
CORS(app)

CAT_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_emotion_model.pkl')
DOG_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'dog_emotion_model.pkl')
AUDIO_CLASSIFIER_PATH = os.path.join(os.path.dirname(__file__), 'models', 'audio_classifier.keras')
CAT_EYE_DISEASE_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_eyes_disease.pt')
CAT_EYE_DISEASE_CLASSES = ['Cataracts', 'Conjunctivitis', 'Corneal_Ulcer', 'Glaucoma', 'Healthy', 'Uveitis']
DOG_EYE_DISEASE_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'dog_eyes_disease.pt')
DOG_EYE_DISEASE_CLASSES = ['cataract', 'cherry eye', 'conjunctivitis', 'glaucoma', 'iris atrophy']
CAT_DOG_DETECTION_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_dog_detection.pt')
CAT_DOG_DETECTION_CLASSES = ['cat', 'dog']
PET_BREED_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'pet_breed.pt')
PET_BREED_CLASSES = [
    'cat_bengal', 'cat_burmese', 'cat_dragon_li', 'cat_khao_manee', 'cat_persian',
    'cat_russian_blue', 'cat_scottish_fold', 'cat_siamese', 'cat_singapura',
    'dog_beagle', 'dog_chihuahua', 'dog_german_shepherd', 'dog_labrador_retriever',
    'dog_phu_quoc_ridgeback', 'dog_pomeranian', 'dog_pug', 'dog_rottweiler',
    'dog_sheltie', 'dog_shiba', 'dog_shih_tzu', 'dog_thai_bangkaew',
    'korat-cat', 'siberian-husky',
]
# Split breed classes into cat/dog groups for species-filtered responses.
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

# Classifier output index → species label.
# Loaded from labels.json to guarantee the order matches Colab training exactly.
# Fall back to hardcoded values only when the file is absent.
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

# ── Keras compat: Dense accepts 'quantization_config' from Keras 3 saves ──────
# audio_classifier.keras was saved with Keras >= 3.1 which adds a
# 'quantization_config' field to Dense layer configs. TF 2.16 ships with an
# older Keras 3 that doesn't recognise this kwarg, causing a load error.
# Patching Dense.__init__ directly (after TF import) is the simplest fix:
# every Dense layer's from_config calls cls(**config), and our patched __init__
# accepts and discards the unknown key without touching any internal paths.
try:
    _orig_dense_init = tf.keras.layers.Dense.__init__

    def _compat_dense_init(self, *args, quantization_config=None, **kwargs):
        """Accept and discard quantization_config added by newer Keras exports."""
        _orig_dense_init(self, *args, **kwargs)

    tf.keras.layers.Dense.__init__ = _compat_dense_init
    print('Keras Dense compatibility patch applied (quantization_config ignored).')
except Exception as _patch_err:
    print(f'Note: Dense patch skipped ({_patch_err}).')


cat_rf_model = None
dog_rf_model = None
yamnet_model = None
audio_classifier_model = None   # audio_classifier.keras - loaded once at startup
cat_eye_disease_model = None    # YOLOv8 cat eye disease model
dog_eye_disease_model = None    # YOLOv8 dog eye disease model
cat_dog_detection_model = None  # YOLOv8 cat/dog species detection model
pet_breed_model = None          # YOLOv8 pet breed classification model
model_load_error = None
model_inference_lock = Lock()


def load_models():
    global cat_rf_model, dog_rf_model, yamnet_model, audio_classifier_model, cat_eye_disease_model, dog_eye_disease_model, cat_dog_detection_model, pet_breed_model, model_load_error
    try:
        yamnet_model = hub.load(YAMNET_HANDLE)
        cat_rf_model = joblib.load(CAT_MODEL_PATH)
        if os.path.exists(DOG_MODEL_PATH):
            dog_rf_model = joblib.load(DOG_MODEL_PATH)
        else:
            # Dog model is optional for now; fallback to cat model if absent.
            dog_rf_model = None

        model_load_error = None
        print('Emotion models and YAMNet loaded successfully.')

        # Load audio species classifier (cat / dog / none) once at startup.
        # Isolated so any failure disables only the gate, not the emotion models.
        # Tries multiple strategies to handle keras/tf version mismatches.
        try:
            if os.path.exists(AUDIO_CLASSIFIER_PATH):
                # Strategy 1: tf.keras.models.load_model (works for Keras 3 .keras files)
                clf_loaded = False
                for _compile in (False,):
                    try:
                        audio_classifier_model = tf.keras.models.load_model(
                            AUDIO_CLASSIFIER_PATH,
                            compile=_compile,
                        )
                        clf_loaded = True
                        break
                    except Exception:
                        pass

                # Strategy 2: tf.saved_model.load (for SavedModel-format .keras)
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
            else:
                print(f'Warning: audio_classifier.keras not found at {AUDIO_CLASSIFIER_PATH}. Species gate disabled.')
        except Exception as clf_exc:
            print(f'Warning: audio_classifier.keras failed ({clf_exc}). Species gate disabled.')

        # Load YOLOv8 cat eye disease model.
        try:
            if os.path.exists(CAT_EYE_DISEASE_MODEL_PATH):
                cat_eye_disease_model = YOLO(CAT_EYE_DISEASE_MODEL_PATH)
                print('Cat eye disease YOLOv8 model loaded successfully.')
            else:
                print(f'Warning: cat_eyes_disease.pt not found at {CAT_EYE_DISEASE_MODEL_PATH}.')
        except Exception as eye_exc:
            print(f'Warning: cat_eyes_disease.pt failed to load ({eye_exc}).')

        # Load YOLOv8 dog eye disease model.
        try:
            if os.path.exists(DOG_EYE_DISEASE_MODEL_PATH):
                dog_eye_disease_model = YOLO(DOG_EYE_DISEASE_MODEL_PATH)
                print('Dog eye disease YOLOv8 model loaded successfully.')
            else:
                print(f'Warning: dog_eyes_disease.pt not found at {DOG_EYE_DISEASE_MODEL_PATH}.')
        except Exception as eye_exc:
            print(f'Warning: dog_eyes_disease.pt failed to load ({eye_exc}).')

        # Load YOLOv8 cat/dog species detection model.
        try:
            if os.path.exists(CAT_DOG_DETECTION_MODEL_PATH):
                cat_dog_detection_model = YOLO(CAT_DOG_DETECTION_MODEL_PATH)
                print('Cat/Dog detection YOLOv8 model loaded successfully.')
            else:
                print(f'Warning: cat_dog_detection.pt not found at {CAT_DOG_DETECTION_MODEL_PATH}.')
        except Exception as det_exc:
            print(f'Warning: cat_dog_detection.pt failed to load ({det_exc}).')

        # Load YOLOv8 pet breed classification model.
        try:
            if os.path.exists(PET_BREED_MODEL_PATH):
                pet_breed_model = YOLO(PET_BREED_MODEL_PATH)
                print('Pet breed YOLOv8 model loaded successfully.')
            else:
                print(f'Warning: pet_breed.pt not found at {PET_BREED_MODEL_PATH}.')
        except Exception as breed_exc:
            print(f'Warning: pet_breed.pt failed to load ({breed_exc}).')
    except Exception as exc:
        model_load_error = str(exc)
        print(f'Failed to load AI assets: {model_load_error}')


def colab_preprocess_audio(audio):
    """Preprocessing applied during Colab training — must match exactly.

    Normalises the waveform to a target RMS of 0.1 then hard-clips to [-1, 1].
    Applied ONLY to the audio classifier (species gate) path.
    NO augmentation, NO gain shifts, NO pitch changes are performed.
    """
    audio = audio.astype(np.float32)
    rms = np.sqrt(np.mean(audio ** 2))
    if rms > 0:
        audio = audio * (0.1 / rms)
    audio = np.clip(audio, -1.0, 1.0)
    return audio.astype(np.float32)


def preprocess_audio_for_dog_emotion(waveform):
    """Dog-specific audio optimisation applied before YAMNet embedding extraction.

    Dog vocalisations (barks, whines, growls) occupy a different spectral and
    amplitude range than cat sounds, so the emotion model benefits from targeted
    signal conditioning:

    1. Silence trim  — strips leading/trailing silence so quiet frames don't
                       dilute the mean-pooled YAMNet embeddings.  Top-dB = 30
                       is gentle enough to keep soft whines.
    2. Pre-emphasis  — applies a 1st-order high-shelf filter (α = 0.97) to boost
                       the high-frequency energy that dominates barks/whines and
                       is often rolled off by phone microphones.
    3. RMS normalise — scales to a target RMS of 0.1 (identical to the Colab
                       training pipeline) then hard-clips to [-1, 1].

    This function is applied ONLY to the dog emotion path.  The cat path and
    the species-gate path each use their own separate preprocessing.
    """
    audio = waveform.astype(np.float32)

    # 1. Trim leading/trailing silence (top_db=30 keeps soft vocalisations).
    audio_trimmed, _ = librosa.effects.trim(audio, top_db=30)
    # Preserve original if trimming removed everything meaningful.
    if audio_trimmed.size < TARGET_SAMPLE_RATE * 0.1:  # < 100 ms left → skip trim
        audio_trimmed = audio

    # 2. Pre-emphasis — y[n] = x[n] - α * x[n-1], α = 0.97.
    alpha = 0.97
    audio_pe = np.append(audio_trimmed[0], audio_trimmed[1:] - alpha * audio_trimmed[:-1])

    # 3. RMS normalise to 0.1 and clip (matches Colab training amplitude).
    rms = np.sqrt(np.mean(audio_pe ** 2))
    if rms > 0:
        audio_pe = audio_pe * (0.1 / rms)
    audio_pe = np.clip(audio_pe, -1.0, 1.0)

    return audio_pe.astype(np.float32)


def preprocess_audio_for_cat_emotion(waveform):
    """Cat emotion preprocessing — must match the Colab training pipeline exactly.

    THE ROOT CAUSE OF MISCLASSIFICATION: The cat RF model was trained on Colab
    using fixed 3-second audio windows.  Every training sample therefore produced
    the same number of YAMNet frames (~18), giving the RF a consistent embedding
    distribution at training time.  Sending variable-length audio (e.g. a 1-second
    meow produces ~6 frames vs ~18 at training time) shifts that distribution
    dramatically — a happy meow can look like fighting because the mean-pooled
    embedding is completely different.

    EXACT COLAB STEPS REPLICATED HERE:
    1. Pad-or-truncate to TARGET_SAMPLES (16000 x 3 = 48000 samples / 3 s).
       Short clips are zero-padded at the end.  Long clips keep the first 3 s.
       This guarantees YAMNet always produces the same frame count as training.
    2. RMS normalise to 0.1 then hard-clip to [-1, 1].
       Matches the amplitude scaling used during Colab data preparation.

    NOT applied: pre-emphasis (not in Colab pipeline), silence trimming (breaks
    the fixed-window guarantee), energy-weighted pooling (Colab used simple mean).
    """
    audio = waveform.astype(np.float32)

    # 1. Pad or truncate to exactly 3 seconds — critical for frame-count consistency.
    if audio.size < TARGET_SAMPLES:
        audio = np.pad(audio, (0, TARGET_SAMPLES - audio.size))
    else:
        audio = audio[:TARGET_SAMPLES]

    # 2. RMS normalise to 0.1 and clip — identical to Colab training preprocessing.
    rms = np.sqrt(np.mean(audio ** 2))
    if rms > 0:
        audio = audio * (0.1 / rms)
    audio = np.clip(audio, -1.0, 1.0)

    return audio.astype(np.float32)


def preprocess_audio_for_yamnet(audio_bytes, filename):
    """Load audio and return the raw waveform (16 kHz mono float32).

    No padding or truncation is applied — both the species classifier and the
    emotion model receive the original-length signal, which matches the Colab
    training pipeline for both models.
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
            # Expo Android recordings are commonly m4a/mp4; fallback convert to WAV via ffmpeg.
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

        waveform = waveform.astype(np.float32)

        # ── raw waveform returned here — species gate and emotion models apply
        # their own species-specific preprocessing independently downstream.
        # Cat emotion: pad/truncate to 3 s (matches Colab fixed-window training).
        # Dog emotion: trim + pre-emphasis + RMS normalise.
        # Species gate: RMS normalise only (colab_preprocess_audio).
        return waveform
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)
        if converted_path and os.path.exists(converted_path):
            os.remove(converted_path)


def classify_audio_species(waveform):
    """Classify audio as 'cat', 'dog', or 'none' using audio_classifier.keras.

    IMPORTANT: audio_classifier.keras expects YAMNet embeddings (shape [1, 1024])
    as input — NOT raw waveform samples. We extract embeddings via yamnet_model
    first (same pipeline as the emotion models) then forward them to the classifier.
    """
    if audio_classifier_model is None:
        raise RuntimeError('Audio classifier model is not loaded.')
    if yamnet_model is None:
        raise RuntimeError('YAMNet not loaded — cannot extract embeddings for species classification.')

    # Step 1: apply Colab-identical RMS normalisation before embedding extraction.
    # This MUST match the preprocessing used during audio_classifier.keras training.
    # No augmentation, no gain — only RMS normalise + clip (target RMS = 0.1).
    waveform_clf = colab_preprocess_audio(waveform)

    # Step 2: extract YAMNet frame-level embeddings from the normalised waveform.
    _, embeddings, _ = yamnet_model(tf.convert_to_tensor(waveform_clf, dtype=tf.float32))
    embeddings_np = embeddings.numpy()

    if embeddings_np.ndim != 2 or embeddings_np.shape[0] == 0:
        raise ValueError('Could not extract YAMNet embeddings for species classification.')

    # Step 2: mean-pool across time frames -> shape (1024,), same as emotion models.
    feature_vector = np.mean(embeddings_np, axis=0)  # shape: (1024,)
    input_tensor = tf.convert_to_tensor(
        feature_vector.reshape(1, -1), dtype=tf.float32  # shape: (1, 1024)
    )

    # Step 3: run classifier. Handles both Keras model objects and SavedModels.
    try:
        predictions = audio_classifier_model(input_tensor, training=False)
    except TypeError:
        # SavedModel serving signature fallback.
        infer = audio_classifier_model.signatures.get('serving_default')
        if infer is None:
            infer = list(audio_classifier_model.signatures.values())[0]
        output_key = list(infer.structured_outputs.keys())[0]
        predictions = infer(input_tensor)[output_key]

    # Step 4: argmax to get the predicted species label.
    # The Keras model's output layer already has softmax activation, so
    # model output is already probabilities summing to 1. Applying softmax
    # again would push all values toward 1/N (uniform) — destroying confidence.
    raw_out = predictions[0]
    # Gracefully handle both tensors and numpy arrays.
    probs = raw_out.numpy() if hasattr(raw_out, 'numpy') else np.array(raw_out)
    predicted_index = int(np.argmax(probs))
    species = AUDIO_CLASSIFIER_LABELS.get(predicted_index, 'none')
    confidence = float(probs[predicted_index])

    print(f'[Classifier] detected={species} confidence={confidence:.3f} probs={dict(zip(AUDIO_CLASSIFIER_LABELS.values(), probs.tolist()))}')
    return species, confidence


def predict_from_waveform(waveform, rf_model, pet_type='cat'):
    # Apply species-specific audio optimisation before embedding extraction.
    # Each path is tuned to the spectral/amplitude profile of that species'
    # vocalisations.  The species-gate path uses its own colab_preprocess_audio.
    if pet_type == 'dog':
        waveform = preprocess_audio_for_dog_emotion(waveform)
    elif pet_type == 'cat':
        waveform = preprocess_audio_for_cat_emotion(waveform)

    _, embeddings, _ = yamnet_model(tf.convert_to_tensor(waveform, dtype=tf.float32))
    embeddings_np = embeddings.numpy()
    if embeddings_np.ndim != 2 or embeddings_np.shape[0] == 0:
        raise ValueError('Could not extract YAMNet embeddings from audio.')

    # Simple mean pooling across all frames — identical to Colab training.
    # Fixed-length 3s input (enforced in preprocess_audio_for_cat_emotion) means
    # all inference samples have the same frame count as training samples, so
    # plain mean is both correct and consistent with what the RF was fitted on.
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

        # Support both numeric classes and direct string labels from training.
        if isinstance(class_idx, (np.integer, int, np.int32, np.int64)):
            label = label_by_index.get(int(class_idx))
        elif isinstance(class_idx, str):
            normalized = class_idx.strip().lower()
            label = valid_label_lookup.get(normalized)
        else:
            try:
                label = label_by_index.get(int(class_idx))
            except (TypeError, ValueError):
                label = None

        if label:
            all_emotions[label] = float(prob)

    # Fallback for unforeseen class labels: preserve probabilities using model class names.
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


load_models()

# ─── Health Check ─────────────────────────────────────────────────────────────
@app.route('/health', methods=['GET'])
def health():
    return jsonify({'status': 'OK', 'service': 'Animal Rescue AI Services'})


# ─── Emotion Detection ────────────────────────────────────────────────────────
def resolve_emotion_model(pet_type):
    if pet_type == 'dog':
        return dog_rf_model
    return cat_rf_model


def predict_emotion_for_pet(pet_type):
    if 'file' not in request.files:
        return jsonify({'error': 'No audio file provided'}), 400

    file = request.files['file']
    if not file or file.filename == '':
        return jsonify({'error': 'No valid audio file provided'}), 400

    active_model = resolve_emotion_model(pet_type)
    if model_load_error or active_model is None or yamnet_model is None:
        return jsonify({
            'error': 'Emotion model is not available. Check server logs.',
            'details': model_load_error,
        }), 500

    try:
        audio_bytes = file.read()
        if not audio_bytes:
            return jsonify({'error': 'Audio file is empty'}), 400

        # Both the species classifier and emotion model use the raw unpadded waveform.
        raw_waveform = preprocess_audio_for_yamnet(audio_bytes, file.filename)

        # ── Step 1: Species gate via audio_classifier.keras ──────────────────
        if audio_classifier_model is not None:
            with model_inference_lock:
                detected_species, classifier_confidence = classify_audio_species(raw_waveform)

            if detected_species != pet_type:
                # Build a human-readable reason for the mismatch.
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
                    'detected_species': detected_species,
                    'expected_species': pet_type,
                    'classifier_confidence': round(classifier_confidence, 6),
                }), 422
        # ── Step 2: Emotion classification ───────────────────────────────────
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
        return jsonify({'error': str(exc)}), 400
    except Exception as exc:
        return jsonify({'error': 'Emotion inference failed', 'details': str(exc)}), 500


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
    """Map disease name to a severity label."""
    severity_map = {
        'Healthy': 'Low',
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
    """Run cat_dog_detection model on image_path.

    Returns (species, confidence) where species is 'cat', 'dog', or None.
    If multiple detections, picks the one with the highest confidence.
    Returns None if confidence < 40%.
    """
    if cat_dog_detection_model is None:
        return None, 0.0

    results = cat_dog_detection_model(image_path, verbose=False)
    # Use the model's own class name mapping (model.names) for accuracy.
    model_names = cat_dog_detection_model.names  # e.g. {0: 'cat', 1: 'dog'}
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
        return None, best_conf
    return best_cls, best_conf


@app.route('/predict/eye-disease/cat', methods=['POST'])
def predict_cat_eye_disease():
    """Cat eye disease detection using YOLOv8 model (cat_eyes_disease.pt).

    Runs YOLOv8 inference on the uploaded image.  If multiple detections are
    returned, the one with the highest confidence is selected.
    Classes: Cataracts, Conjunctivitis, Corneal_Ulcer, Glaucoma, Healthy, Uveitis
    """
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    if cat_eye_disease_model is None:
        return jsonify({'error': 'Cat eye disease model is not loaded. Check server logs.'}), 500

    file = request.files['file']
    temp_path = None
    try:
        # Save uploaded image to a temp file for YOLO inference.
        suffix = os.path.splitext(file.filename or '')[-1] or '.jpg'
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            tmp.write(file.read())

        # Species gate: verify this is a cat image.
        detected_species, det_conf = detect_species_from_image(temp_path)
        print(f'[CatEyeDisease] Species gate: detected={detected_species} conf={det_conf:.3f}')
        if detected_species is None:
            return jsonify({
                'error': 'image_mismatch',
                'message': 'Not a valid cat or dog image. Please upload a clear photo of your cat\'s eye.',
            }), 422
        if detected_species != 'cat':
            return jsonify({
                'error': 'image_mismatch',
                'message': f'This looks like a {detected_species} image. Please upload a cat eye photo in the cat section.',
                'detected_species': detected_species,
                'expected_species': 'cat',
            }), 422

        # Run YOLOv8 disease inference.
        results = cat_eye_disease_model(temp_path, verbose=False)

        # Parse detections — pick the one with highest confidence.
        best_conf = 0.0
        best_cls = None
        all_detections = {}  # class_name -> max confidence seen

        for r in results:
            boxes = r.boxes
            if boxes is None or len(boxes) == 0:
                continue
            for i in range(len(boxes)):
                cls_id = int(boxes.cls[i].item())
                conf = float(boxes.conf[i].item())
                cls_name = CAT_EYE_DISEASE_CLASSES[cls_id] if cls_id < len(CAT_EYE_DISEASE_CLASSES) else f'Class_{cls_id}'

                # Track max confidence per class for the bar chart.
                if cls_name not in all_detections or conf > all_detections[cls_name]:
                    all_detections[cls_name] = round(conf, 4)

                if conf > best_conf:
                    best_conf = conf
                    best_cls = cls_name

        # If YOLO found nothing, report as Healthy with low confidence.
        if best_cls is None:
            best_cls = 'Healthy'
            best_conf = 0.5
            all_detections = {'Healthy': 0.5}

        # Ensure all classes appear in the chart (zeros for undetected).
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
        return jsonify({'error': 'Eye disease inference failed', 'details': str(exc)}), 500
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/eye-disease/dog', methods=['POST'])
def predict_dog_eye_disease():
    """Dog eye disease detection using YOLOv8 model (dog_eyes_disease.pt).

    Runs YOLOv8 inference on the uploaded image.  If multiple detections are
    returned, the one with the highest confidence is selected.
    Classes: cataract, cherry eye, conjunctivitis, glaucoma, iris atrophy
    """
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    if dog_eye_disease_model is None:
        return jsonify({'error': 'Dog eye disease model is not loaded. Check server logs.'}), 500

    file = request.files['file']
    temp_path = None
    try:
        suffix = os.path.splitext(file.filename or '')[-1] or '.jpg'
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            tmp.write(file.read())

        # Species gate: verify this is a dog image.
        detected_species, det_conf = detect_species_from_image(temp_path)
        print(f'[DogEyeDisease] Species gate: detected={detected_species} conf={det_conf:.3f}')
        if detected_species is None:
            return jsonify({
                'error': 'image_mismatch',
                'message': 'Not a valid cat or dog image. Please upload a clear photo of your dog\'s eye.',
            }), 422
        if detected_species != 'dog':
            return jsonify({
                'error': 'image_mismatch',
                'message': f'This looks like a {detected_species} image. Please upload a dog eye photo in the dog section.',
                'detected_species': detected_species,
                'expected_species': 'dog',
            }), 422

        results = dog_eye_disease_model(temp_path, verbose=False)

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
        return jsonify({'error': 'Eye disease inference failed', 'details': str(exc)}), 500
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/eye-disease', methods=['POST'])
def predict_eye_disease():
    """Fallback generic eye disease endpoint — returns mock data."""
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    diseases = ['Healthy', 'Conjunctivitis', 'Cataract', 'Glaucoma', 'Corneal Ulcer', 'Entropion']
    weights = [40, 25, 15, 10, 6, 4]
    chosen = random.choices(diseases, weights=weights)[0]
    confidence = round(random.uniform(0.70, 0.97), 3)

    all_diseases = {}
    remaining = 1.0 - confidence
    others = [d for d in diseases if d != chosen]
    ws = [random.random() for _ in others]
    ws_sum = sum(ws)
    all_diseases[chosen] = confidence
    for i, d in enumerate(others):
        all_diseases[d] = round(remaining * ws[i] / ws_sum, 3)

    return jsonify({
        'disease': chosen,
        'confidence': confidence,
        'all_diseases': all_diseases,
        'severity': get_eye_severity(chosen),
        'recommendation': get_eye_recommendation(chosen),
    })


# ─── Breed Detection ──────────────────────────────────────────────────────────

def _format_breed_name(raw_class_name):
    """Convert raw YOLO class name (e.g. 'dog_german_shepherd') to display name ('German Shepherd')."""
    name = raw_class_name
    # Strip species prefix (cat_, dog_) or suffix (-cat, -husky).
    for prefix in ('cat_', 'dog_'):
        if name.startswith(prefix):
            name = name[len(prefix):]
            break
    # Handle suffix-style classes like 'korat-cat', 'siberian-husky'.
    if name.endswith('-cat'):
        name = name[:-4]
    elif name.endswith('-husky'):
        # Keep 'husky' as part of the breed name.
        pass
    # Replace underscores/hyphens with spaces and title-case.
    return name.replace('_', ' ').replace('-', ' ').title()


def _detect_breed_species(raw_class_name):
    """Determine whether a YOLO breed class belongs to 'cat' or 'dog'."""
    if raw_class_name in CAT_BREED_CLASSES:
        return 'cat'
    if raw_class_name in DOG_BREED_CLASSES:
        return 'dog'
    # Fallback heuristic based on name contents.
    lower = raw_class_name.lower()
    if 'cat' in lower:
        return 'cat'
    if 'dog' in lower or 'husky' in lower:
        return 'dog'
    return 'unknown'


def _run_breed_inference(image_path, species_filter=None):
    """Run pet_breed.pt YOLOv8 inference and return structured results.

    Args:
        image_path: Path to the uploaded image.
        species_filter: 'cat' or 'dog' to restrict results, or None for all.

    Returns a dict ready for JSON response, or raises ValueError on failure.
    """
    if pet_breed_model is None:
        raise RuntimeError('Pet breed model is not loaded. Check server logs.')

    results = pet_breed_model(image_path, verbose=False)

    # Use the model's own class name mapping if available, fallback to PET_BREED_CLASSES.
    model_names = pet_breed_model.names if hasattr(pet_breed_model, 'names') and pet_breed_model.names else None

    all_detections = {}  # raw_class_name -> max confidence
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

    # Apply species filter — only keep breeds matching the requested species.
    if species_filter:
        allowed = CAT_BREED_CLASSES if species_filter == 'cat' else DOG_BREED_CLASSES
        filtered = {k: v for k, v in all_detections.items() if k in allowed}
        # If we found detections but NONE match the requested species, it's a mismatch.
        if all_detections and not filtered:
            # Find what species was actually detected.
            best_raw = max(all_detections, key=all_detections.get)
            actual_species = _detect_breed_species(best_raw)
            return {
                'error': 'species_mismatch',
                'message': f'This image appears to be a {actual_species}. Please upload a {species_filter} photo in the {species_filter} section.',
                'detected_species': actual_species,
                'expected_species': species_filter,
            }
        all_detections = filtered

    if not all_detections:
        return {
            'error': 'no_detection',
            'message': 'Could not detect any pet breed in this image. Please upload a clear photo of your pet.',
        }

    # Sort by confidence descending.
    sorted_breeds = sorted(all_detections.items(), key=lambda x: x[1], reverse=True)

    best_raw, best_conf = sorted_breeds[0]

    # Confidence threshold check — 50%.
    if best_conf < BREED_CONFIDENCE_THRESHOLD:
        return {
            'error': 'low_confidence',
            'message': f'Breed detection confidence is too low ({best_conf * 100:.1f}%). Please upload a clearer photo of your pet.',
            'confidence': round(best_conf, 4),
        }

    best_species = _detect_breed_species(best_raw)
    best_display = _format_breed_name(best_raw)

    # Build top breeds list (up to 5).
    top_breeds = []
    for raw_name, conf in sorted_breeds[:5]:
        top_breeds.append({
            'breed': _format_breed_name(raw_name),
            'confidence': round(conf, 4),
            'species': _detect_breed_species(raw_name).capitalize(),
        })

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
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    if pet_breed_model is None:
        return jsonify({'error': 'Pet breed model is not loaded. Check server logs.'}), 500

    file = request.files['file']
    temp_path = None
    try:
        suffix = os.path.splitext(file.filename or '')[-1] or '.jpg'
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            tmp.write(file.read())

        result = _run_breed_inference(temp_path, species_filter='cat')

        # Check for error responses from the inference helper.
        if 'error' in result:
            status = 422 if result['error'] == 'species_mismatch' else 400
            return jsonify(result), status

        return jsonify(result)
    except Exception as exc:
        print(f'[CatBreed] Inference error: {exc}')
        return jsonify({'error': 'Breed inference failed', 'details': str(exc)}), 500
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/breed/dog', methods=['POST'])
def predict_dog_breed():
    """Dog breed detection — only returns dog breed results."""
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    if pet_breed_model is None:
        return jsonify({'error': 'Pet breed model is not loaded. Check server logs.'}), 500

    file = request.files['file']
    temp_path = None
    try:
        suffix = os.path.splitext(file.filename or '')[-1] or '.jpg'
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            tmp.write(file.read())

        result = _run_breed_inference(temp_path, species_filter='dog')

        if 'error' in result:
            status = 422 if result['error'] == 'species_mismatch' else 400
            return jsonify(result), status

        return jsonify(result)
    except Exception as exc:
        print(f'[DogBreed] Inference error: {exc}')
        return jsonify({'error': 'Breed inference failed', 'details': str(exc)}), 500
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.route('/predict/breed', methods=['POST'])
def predict_breed():
    """Generic breed detection — returns best breed across all species."""
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    if pet_breed_model is None:
        return jsonify({'error': 'Pet breed model is not loaded. Check server logs.'}), 500

    file = request.files['file']
    temp_path = None
    try:
        suffix = os.path.splitext(file.filename or '')[-1] or '.jpg'
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            tmp.write(file.read())

        result = _run_breed_inference(temp_path, species_filter=None)

        if 'error' in result:
            return jsonify(result), 400

        return jsonify(result)
    except Exception as exc:
        print(f'[Breed] Inference error: {exc}')
        return jsonify({'error': 'Breed inference failed', 'details': str(exc)}), 500
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


# ─── OCR Medical Records ──────────────────────────────────────────────────────
@app.route('/ocr/extract', methods=['POST'])
def ocr_extract():
    """
    Receives PDF or image of vet report, extracts text using Tesseract.
    
    Real implementation:
    import pytesseract
    from PIL import Image
    img = Image.open(file)
    text = pytesseract.image_to_string(img)
    """
    if 'file' not in request.files:
        return jsonify({'error': 'No file provided'}), 400

    # Mock OCR response
    mock_text = """VETERINARY MEDICAL RECORD
Patient: Buddy (Labrador, 3 years, Male)
Date: 2026-03-20
Vet: Dr. Sarah Johnson - City Animal Clinic

Chief Complaint: Routine check-up and vaccination
Weight: 28.5 kg  Temperature: 38.4°C  Heart Rate: 72 bpm

Examination:
- General health: Good
- Eyes: Clear, no discharge
- Ears: Clean
- Teeth: Mild tartar build-up
- Coat: Shiny, no parasites

Diagnosis: Healthy. Mild dental scaling recommended.

Treatment:
- Rabies vaccine administered (Batch: RB2026-044)
- Flea/tick prevention applied
- Dental chew recommended daily

Next Visit: 2026-09-20 (6-month check-up)
"""
    structured = {
        'patient_name': 'Buddy',
        'species': 'Labrador',
        'visit_date': '2026-03-20',
        'vet_name': 'Dr. Sarah Johnson',
        'clinic': 'City Animal Clinic',
        'weight_kg': 28.5,
        'temperature_c': 38.4,
        'heart_rate_bpm': 72,
        'diagnosis': 'Healthy',
        'treatments': ['Rabies vaccine', 'Flea/tick prevention'],
        'next_visit': '2026-09-20',
    }

    return jsonify({'text': mock_text, 'structured': structured})


# ─── Run ─────────────────────────────────────────────────────────────────────
if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5001))
    print(f'\nAnimal Rescue AI Services')
    print(f'Running on http://localhost:{port}\n')
    app.run(host='0.0.0.0', port=port, debug=True, use_reloader=False)
