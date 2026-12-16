// Server rules mirrored from ai-services/app.py (the source of truth).
//
// Every threshold, label list, advice string and error message the Flask
// service uses for /predict/* is repeated here so an on-device result is the
// same JSON the server would have returned. When app.py changes, update this
// file and re-run `node test-ondevice/run.js` (the parity fixtures are
// generated from app.py itself, so a drift shows up as a test failure).

// ─── Limits / thresholds (app.py "Configuration") ───────────────────────────
export const MAX_AUDIO_SECONDS = 30;
export const MIN_AUDIO_SECONDS = 0.5;
export const MAX_IMAGE_PIXELS = 100000000;

export const BREED_CONFIDENCE_THRESHOLD = 0.5;
export const BREED_CANDIDATE_CONF = 0.15;
export const MIXED_BREED_TOP1_MAX = 0.6;
export const MIXED_BREED_TOP2_MIN = 0.25;
export const MIXED_BREED_IOU_MIN = 0.5;
export const EYE_DISEASE_CONFIDENCE_THRESHOLD = 0.4;
export const SPECIES_GATE_THRESHOLD = 0.4;

// Ultralytics predict() defaults used by every YOLO call in app.py
// (conf is overridden only for the breed model: BREED_CANDIDATE_CONF).
export const YOLO_DEFAULT_CONF = 0.25;
export const YOLO_IOU = 0.7;
export const YOLO_MAX_DET = 300;

export const TARGET_SAMPLE_RATE = 16000;
export const TARGET_SAMPLES = TARGET_SAMPLE_RATE * 3;

// ─── Fixed model metadata (must match training) ─────────────────────────────
export const CAT_EYE_DISEASE_CLASSES = ['Cataracts', 'Conjunctivitis', 'Corneal_Ulcer', 'Glaucoma', 'Healthy', 'Uveitis'];
export const DOG_EYE_DISEASE_CLASSES = ['cataract', 'cherry eye', 'conjunctivitis', 'glaucoma', 'iris atrophy'];
export const PET_BREED_CLASSES = [
  'cat_bengal', 'cat_burmese', 'cat_dragon_li', 'cat_khao_manee', 'cat_persian',
  'cat_russian_blue', 'cat_scottish_fold', 'cat_siamese', 'cat_singapura',
  'dog_beagle', 'dog_chihuahua', 'dog_german_shepherd', 'dog_labrador_retriever',
  'dog_phu_quoc_ridgeback', 'dog_pomeranian', 'dog_pug', 'dog_rottweiler',
  'dog_sheltie', 'dog_shiba', 'dog_shih_tzu', 'dog_thai_bangkaew',
  'korat-cat', 'siberian-husky',
];
export const CAT_BREED_CLASSES = PET_BREED_CLASSES.filter((c) => c.startsWith('cat_') || c.endsWith('-cat'));
export const DOG_BREED_CLASSES = PET_BREED_CLASSES.filter((c) => c.startsWith('dog_') || c.endsWith('-husky'));
// cat_dog_detection.pt names (lower-cased by app.py before comparing).
export const CAT_DOG_DETECTION_CLASSES = ['Cat', 'Dog'];
// models/labels.json of the audio species classifier.
export const AUDIO_CLASSIFIER_LABELS = ['cat', 'dog', 'none'];

export const CAT_LABEL_BY_INDEX = ['Angry', 'Defense', 'Distressed', 'Fighting', 'Happy'];
export const DOG_LABEL_BY_INDEX = ['Angry', 'Calm', 'Distressed', 'Neutral'];

// ─── Advice / recommendation strings ────────────────────────────────────────
const EMOTION_ADVICE = {
  cat: {
    Angry: 'Give your cat space, reduce stimulation, and avoid forcing contact until it calms down.',
    Defense: 'Your cat seems defensive. Speak softly, keep distance, and remove nearby stress triggers.',
    Distressed: 'Your cat may be distressed. Check for discomfort, provide a quiet area, and monitor closely.',
    Fighting: 'Possible aggressive escalation detected. Separate animals safely and consult a vet if repeated.',
    Happy: 'Your cat sounds happy. Continue positive interaction and enrichment.',
  },
  dog: {
    Angry: 'Your dog may be agitated. Reduce triggers and avoid direct confrontation until calm.',
    Calm: 'Your dog sounds calm. Keep a stable routine and continue gentle positive interaction.',
    Distressed: 'Your dog may be stressed. Check for pain, fear, or environmental stressors.',
    Neutral: 'Your dog seems neutral. Continue observing body language and maintain a reassuring environment.',
  },
};

/** app.py get_emotion_advice(). */
export function getEmotionAdvice(emotion, petType) {
  const map = petType === 'dog' ? EMOTION_ADVICE.dog : EMOTION_ADVICE.cat;
  return Object.prototype.hasOwnProperty.call(map, emotion) ? map[emotion] : 'Monitor your pet closely.';
}

const EYE_SEVERITY = {
  Healthy: 'Normal',
  Conjunctivitis: 'Mild',
  conjunctivitis: 'Mild',
  Cataracts: 'Moderate',
  Cataract: 'Moderate',
  cataract: 'Moderate',
  Corneal_Ulcer: 'Severe',
  'Corneal Ulcer': 'Severe',
  Glaucoma: 'Severe',
  glaucoma: 'Severe',
  Uveitis: 'Moderate',
  Entropion: 'Moderate',
  'cherry eye': 'Moderate',
  'iris atrophy': 'Moderate',
};

const EYE_RECOMMENDATION = {
  Healthy: 'No issues detected. Keep up regular vet check-ups.',
  Conjunctivitis: 'Consult a vet for antibiotic eye drops. Keep the eye clean.',
  conjunctivitis: 'Consult a vet for antibiotic eye drops. Keep the eye clean.',
  Cataracts: 'Veterinary surgical evaluation recommended. Monitor vision closely.',
  Cataract: 'Veterinary surgical evaluation recommended. Monitor vision.',
  cataract: 'Veterinary surgical evaluation recommended. Monitor vision closely.',
  Glaucoma: 'Urgent vet visit required. Glaucoma can cause blindness quickly.',
  glaucoma: 'Urgent vet visit required. Glaucoma can cause blindness quickly.',
  Corneal_Ulcer: 'Immediate vet care needed. Do not rub the eye.',
  'Corneal Ulcer': 'Immediate vet care needed. Do not rub the eye.',
  Uveitis: 'Vet visit recommended. Anti-inflammatory treatment may be needed.',
  Entropion: 'Surgical correction may be required. Consult an ophthalmologist vet.',
  'cherry eye': 'Vet visit recommended. Surgical repositioning of the gland may be needed.',
  'iris atrophy': "Monitor your dog's vision. Consult a vet for regular eye exams.",
};

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** app.py get_eye_severity(). */
export const getEyeSeverity = (disease) => (own(EYE_SEVERITY, disease) ? EYE_SEVERITY[disease] : 'Moderate');

/** app.py get_eye_recommendation(). */
export const getEyeRecommendation = (disease) =>
  (own(EYE_RECOMMENDATION, disease) ? EYE_RECOMMENDATION[disease] : 'Consult your veterinarian.');

// ─── Messages ───────────────────────────────────────────────────────────────
export const MESSAGES = {
  imageInvalid: 'Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.',
  audioEmpty: 'Audio file is empty or unreadable.',
  timeout: 'Inference timed out. Please try again with a clearer file.',
  pdfPassword: 'This PDF is password protected. Please upload an unlocked copy.',
  pdfEmpty: 'The PDF has no pages.',
  pdfCorrupt: 'Invalid or corrupted PDF file.',
  noText: 'No readable text was found in the document. Try a clearer, well-lit photo or a higher-quality scan.',
};
