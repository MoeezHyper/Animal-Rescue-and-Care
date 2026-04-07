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

try:
    import imageio_ffmpeg
except Exception:
    imageio_ffmpeg = None

load_dotenv()

app = Flask(__name__)
CORS(app)

CAT_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'cat_emotion_model.pkl')
DOG_MODEL_PATH = os.path.join(os.path.dirname(__file__), 'models', 'dog_emotion_model.pkl')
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

cat_rf_model = None
dog_rf_model = None
yamnet_model = None
model_load_error = None
model_inference_lock = Lock()


def load_models():
    global cat_rf_model, dog_rf_model, yamnet_model, model_load_error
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
    except Exception as exc:
        model_load_error = str(exc)
        print(f'Failed to load AI assets: {model_load_error}')


def preprocess_audio_for_yamnet(audio_bytes, filename):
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

        # Remove leading/trailing near-silence so recorded clips don't start with empty audio.
        trimmed, _ = librosa.effects.trim(waveform, top_db=30)
        if trimmed is not None and trimmed.size > 0:
            waveform = trimmed

        # For clips longer than target length, select the highest-energy window instead of first 3s.
        if waveform.shape[0] > TARGET_SAMPLES:
            window_size = TARGET_SAMPLES
            hop = max(1, TARGET_SAMPLE_RATE // 10)  # 100ms stride
            best_start = 0
            best_energy = -1.0

            for start in range(0, waveform.shape[0] - window_size + 1, hop):
                segment = waveform[start:start + window_size]
                energy = float(np.mean(np.square(segment)))
                if energy > best_energy:
                    best_energy = energy
                    best_start = start

            waveform = waveform[best_start:best_start + window_size]

        # Match training-time fixed length of 3 seconds.
        if waveform.shape[0] < TARGET_SAMPLES:
            waveform = np.pad(waveform, (0, TARGET_SAMPLES - waveform.shape[0]), mode='constant')

        # Peak-normalize for loudness consistency across microphones.
        peak = float(np.max(np.abs(waveform))) if waveform.size else 0.0
        if peak > 1e-8:
            waveform = waveform / peak

        return waveform
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)
        if converted_path and os.path.exists(converted_path):
            os.remove(converted_path)


def predict_from_waveform(waveform, rf_model, pet_type='cat'):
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

        waveform = preprocess_audio_for_yamnet(audio_bytes, file.filename)
        with model_inference_lock:
            emotion, confidence, all_emotions = predict_from_waveform(waveform, active_model, pet_type)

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
@app.route('/predict/eye-disease', methods=['POST'])
def predict_eye_disease():
    """
    Receives pet eye image, classifies disease.
    Currently returns mock data — replace with real CNN inference.
    
    Real implementation:
    1. Load image with PIL: img = Image.open(file)
    2. Resize to model input (e.g., 224x224)
    3. Normalize and expand dims
    4. model.predict(img_array)
    5. Return top class
    """
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    # TODO: Load real CNN model
    # model = tf.keras.models.load_model('models/eye_disease_model.h5')
    # class_names = ['Healthy', 'Conjunctivitis', 'Cataract', 'Glaucoma', 'Corneal Ulcer', 'Entropion']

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
        'severity': 'Low' if chosen == 'Healthy' else random.choice(['Mild', 'Moderate', 'Severe']),
        'recommendation': get_eye_recommendation(chosen),
    })


def get_eye_recommendation(disease):
    recs = {
        'Healthy': 'No issues detected. Keep up regular vet check-ups.',
        'Conjunctivitis': 'Consult a vet for antibiotic eye drops. Keep the eye clean.',
        'Cataract': 'Veterinary surgical evaluation recommended. Monitor vision.',
        'Glaucoma': 'Urgent vet visit required. Glaucoma can cause blindness quickly.',
        'Corneal Ulcer': 'Immediate vet care needed. Do not rub the eye.',
        'Entropion': 'Surgical correction may be required. Consult an ophthalmologist vet.',
    }
    return recs.get(disease, 'Consult your veterinarian.')


# ─── Breed Detection ──────────────────────────────────────────────────────────
@app.route('/predict/breed', methods=['POST'])
def predict_breed():
    """
    Receives pet image, returns breed classification.
    
    Real implementation:
    1. Load MobileNetV2 / EfficientNet fine-tuned on Stanford Dogs dataset
    2. Preprocess image (resize, normalize)
    3. Run inference, return top-5 breeds
    """
    if 'file' not in request.files:
        return jsonify({'error': 'No image provided'}), 400

    DOG_BREEDS = [
        'Labrador Retriever', 'Golden Retriever', 'German Shepherd', 'French Bulldog',
        'Poodle', 'Beagle', 'Rottweiler', 'Dachshund', 'Yorkshire Terrier', 'Boxer',
        'Siberian Husky', 'Shih Tzu', 'Doberman', 'Chihuahua', 'Border Collie',
    ]
    CAT_BREEDS = [
        'Persian', 'Siamese', 'Maine Coon', 'Bengal', 'British Shorthair',
        'Ragdoll', 'Scottish Fold', 'Sphynx', 'Abyssinian', 'Norwegian Forest Cat',
    ]

    all_breeds = DOG_BREEDS + CAT_BREEDS
    top_breed = random.choice(all_breeds)
    top_conf = round(random.uniform(0.75, 0.97), 3)
    
    remaining = 1.0 - top_conf
    other_breeds = random.sample([b for b in all_breeds if b != top_breed], 4)
    ws = sorted([random.random() for _ in other_breeds], reverse=True)
    ws_sum = sum(ws)
    top_breeds = [{'breed': top_breed, 'confidence': top_conf}] + [
        {'breed': b, 'confidence': round(remaining * ws[i] / ws_sum, 3)}
        for i, b in enumerate(other_breeds)
    ]

    return jsonify({
        'breed': top_breed,
        'confidence': top_conf,
        'top_breeds': top_breeds,
        'is_mixed': random.random() < 0.15,
        'species': 'Cat' if top_breed in CAT_BREEDS else 'Dog',
    })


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
    print(f'\n🤖 Animal Rescue AI Services')
    print(f'🚀 Running on http://localhost:{port}\n')
    app.run(host='0.0.0.0', port=port, debug=True, use_reloader=False)
