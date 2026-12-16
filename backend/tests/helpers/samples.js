// Flask-shaped AI results (same fields, labels and messages app.py returns),
// used both as stub Flask responses and as on-device results.

const catEmotion = () => ({
  emotion: 'Happy',
  confidence: 0.81,
  all_emotions: { Angry: 0.02, Defense: 0.05, Distressed: 0.07, Fighting: 0.05, Happy: 0.81 },
  pet_type: 'cat',
  advice: 'Your cat sounds happy. Continue positive interaction and enrichment.',
  audio_duration_seconds: 3.2,
});

const dogEmotion = () => ({
  emotion: 'Calm',
  confidence: 0.64,
  all_emotions: { Angry: 0.1, Calm: 0.64, Distressed: 0.06, Neutral: 0.2 },
  pet_type: 'dog',
  advice: 'Your dog sounds calm. Keep a stable routine and continue gentle positive interaction.',
  audio_duration_seconds: 4.01,
});

const catEye = () => ({
  disease: 'Corneal Ulcer',
  confidence: 0.7731,
  all_diseases: { Corneal_Ulcer: 0.7731, Cataracts: 0, Conjunctivitis: 0, Glaucoma: 0, Healthy: 0, Uveitis: 0 },
  severity: 'Severe',
  recommendation: 'Immediate vet care needed. Do not rub the eye.',
  pet_type: 'cat',
});

const dogEye = () => ({
  disease: 'Cherry Eye',
  confidence: 0.912,
  all_diseases: { 'cherry eye': 0.912, cataract: 0, conjunctivitis: 0.12, glaucoma: 0, 'iris atrophy': 0 },
  severity: 'Moderate',
  recommendation: 'Vet visit recommended. Surgical repositioning of the gland may be needed.',
  pet_type: 'dog',
});

const dogBreed = () => ({
  breed: 'Shiba',
  confidence: 0.6812,
  species: 'Dog',
  top_breeds: [
    { breed: 'Shiba', confidence: 0.6812, species: 'Dog' },
    { breed: 'Thai Bangkaew', confidence: 0.1734, species: 'Dog' },
  ],
  top_predictions: [
    { breed: 'Shiba', confidence: 0.6812 },
    { breed: 'Thai Bangkaew', confidence: 0.1734 },
  ],
  is_mixed: false,
  mixed_breeds: [],
  mixed_label: null,
});

const mixedDogBreed = () => ({
  breed: 'Beagle',
  confidence: 0.45,
  species: 'Dog',
  top_breeds: [
    { breed: 'Beagle', confidence: 0.45, species: 'Dog' },
    { breed: 'Pug', confidence: 0.31, species: 'Dog' },
  ],
  top_predictions: [
    { breed: 'Beagle', confidence: 0.45 },
    { breed: 'Pug', confidence: 0.31 },
  ],
  is_mixed: true,
  mixed_breeds: ['Beagle', 'Pug'],
  mixed_label: 'Beagle / Pug mix',
});

const catBreed = () => ({
  breed: 'Korat',
  confidence: 0.88,
  species: 'Cat',
  top_breeds: [{ breed: 'Korat', confidence: 0.88, species: 'Cat' }],
  top_predictions: [{ breed: 'Korat', confidence: 0.88 }],
  is_mixed: false,
  mixed_breeds: [],
  mixed_label: null,
});

const ocr = () => ({
  text: 'Happy Paws Veterinary Clinic\nPet Name: Bruno\nSpecies: Dog\nVisit Date: 12/03/2026\nVet: Dr. Sara Khan\nDiagnosis: Otitis externa',
  structured: {
    clinic_name: 'Happy Paws Veterinary Clinic',
    pet_name: 'Bruno',
    species: 'Dog',
    visit_date: '2026-03-12',
    vet_name: 'Dr. Sara Khan',
    diagnosis: 'Otitis externa',
    weight_kg: 28.5,
    weight: '28.5 kg',
    medications: [{ dosage: '250 mg', name: 'Amoxicillin', frequency: 'twice daily', duration: '7 days' }],
    vaccinations: ['Rabies', 'DHPP'],
    lab_results: { WBC: '11.2 x10^9/L' },
  },
  summary: 'Bruno (dog, 28.5 kg) was seen by Dr. Sara Khan at Happy Paws Veterinary Clinic on 12 March 2026. Diagnosis: Otitis externa.',
  confidence: 0.8731,
  pages: 1,
  page_sources: ['ocr'],
  truncated_pages: false,
});

module.exports = { catEmotion, dogEmotion, catEye, dogEye, dogBreed, mixedDogBreed, catBreed, ocr };
