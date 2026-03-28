import os
import json
import random
from flask import Flask, request, jsonify
from flask_cors import CORS
from dotenv import load_dotenv

load_dotenv()

app = Flask(__name__)
CORS(app)

# ─── Health Check ─────────────────────────────────────────────────────────────
@app.route('/health', methods=['GET'])
def health():
    return jsonify({'status': 'OK', 'service': 'Animal Rescue AI Services'})


# ─── Emotion Detection ────────────────────────────────────────────────────────
@app.route('/predict/emotion', methods=['POST'])
def predict_emotion():
    """
    Receives audio file (wav/mp3/ogg), runs audio classification.
    Currently returns mock data — replace with real model inference.
    
    Real implementation:
    1. Save uploaded file temporarily
    2. Load with librosa: y, sr = librosa.load(path)
    3. Extract MFCCs: mfccs = librosa.feature.mfcc(y=y, sr=sr, n_mfcc=40)
    4. Pass to trained TensorFlow model
    5. Return prediction
    """
    if 'file' not in request.files:
        return jsonify({'error': 'No audio file provided'}), 400

    file = request.files['file']
    # TODO: Load real TensorFlow model and run inference
    # model = tf.keras.models.load_model('models/emotion_model.h5')

    emotions = ['Happy', 'Sad', 'Stressed', 'Anxious', 'Neutral', 'Excited', 'Angry']
    chosen = random.choices(emotions, weights=[35, 15, 15, 10, 15, 8, 2])[0]
    
    all_emotions = {e: round(random.uniform(0.01, 0.15), 3) for e in emotions}
    total = sum(all_emotions.values())
    confidence = round(random.uniform(0.72, 0.96), 3)
    all_emotions[chosen] = confidence
    
    # Normalize remaining
    remaining = 1.0 - confidence
    others = [e for e in emotions if e != chosen]
    weights = [random.random() for _ in others]
    w_sum = sum(weights)
    for i, e in enumerate(others):
        all_emotions[e] = round(remaining * weights[i] / w_sum, 3)

    return jsonify({
        'emotion': chosen,
        'confidence': confidence,
        'all_emotions': all_emotions,
        'advice': get_emotion_advice(chosen),
    })


def get_emotion_advice(emotion):
    advice_map = {
        'Happy': 'Your pet is feeling great! Keep up the good care.',
        'Sad': 'Your pet may need extra attention and playtime.',
        'Stressed': 'Try to reduce environmental stressors. Consult a vet if persistent.',
        'Anxious': 'Consider calming techniques or anxiety-reducing products. Vet consultation recommended.',
        'Neutral': 'Your pet seems calm and comfortable.',
        'Excited': 'Great energy! Make sure they have outlets for play.',
        'Angry': 'Give your pet space and consult a vet or behaviourist.',
    }
    return advice_map.get(emotion, 'Monitor your pet closely.')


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
    app.run(host='0.0.0.0', port=port, debug=True)
