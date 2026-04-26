# Animal Rescue and Care

Mobile-first rescue and pet-care platform built with React Native (Expo), Node.js/Express, Supabase, and a Python Flask AI service.

## Project Structure

```text
Animal Rescue and Care/
├── frontend/       # Expo React Native app
├── backend/        # Express API + Supabase integration
└── ai-services/    # Flask AI inference service
```

## Features

- Authentication (email, Google OAuth, password reset)
- Pet management and health dashboard
- Audio-based pet emotion detection
- Eye disease detection (image)
- Breed detection (image)
- OCR medical records upload/extraction
- Nutrition tracking
- Vaccination management
- Vet appointments
- Street animal reporting
- Pet adoption workflow
- Donations and role-based dashboards

## AI Status

### Live

- Emotion endpoint in ai-services uses a trained model file:
  - ai-services/models/cat_emotion_model.pkl
  - Runtime pipeline: audio -> librosa resample/mono -> fixed 3 seconds -> YAMNet embeddings -> RandomForest predict_proba
  - Classes: Angry, Defense, Distressed, Fighting, Happy

### Mock (for now)

- Eye disease, breed, and OCR endpoints currently return mock responses in ai-services/app.py.

## Prerequisites

- Node.js 18+
- npm 9+
- Python 3.10 (recommended)
- Supabase project
- Cloudinary account
- Expo Go / Android emulator / iOS simulator

## Environment Setup

### 1) Backend env

```bash
cd backend
cp .env.example .env
```

Fill values in backend/.env:

- JWT and app settings
- Supabase URL/keys
- Cloudinary credentials
- Email credentials
- FLASK_AI_URL (default: http://localhost:5001)

### 2) Frontend env

```bash
cd frontend
cp .env.example .env
```

Important:

- For real device testing, set EXPO_PUBLIC_API_URL to your machine LAN IP, for example http://192.168.1.10:5000/api
- For Android emulator, frontend/src/api/axiosClient.js already falls back to http://10.0.2.2:5000/api

## Run Locally

Open 3 terminals from project root.

### Terminal A: Backend

```bash
cd backend
npm install
npm run dev
```

Backend health check: http://localhost:5000/health

### Terminal B: AI Service

```bash
cd ai-services
.\.venv-cpython\Scripts\activate
pip install -r requirements.txt # or python -m pip install -r requirements.txt
python app.py
```

AI service health check: http://localhost:5001/health

### Terminal C: Frontend

```bash
cd frontend
npm install
npx expo run:android  # npm start
```

Then press:

- a for Android
- i for iOS
- or scan QR in Expo Go

## Audio Emotion Request Flow

Frontend sends multipart field audio to backend endpoint /api/ai/emotion.

Backend uses multer memory upload, forwards as multipart field file to Flask /predict/emotion, stores results in ai_predictions, and returns prediction payload to frontend.

Accepted audio MIME types include:

- audio/mpeg
- audio/wav
- audio/ogg
- audio/mp4
- audio/webm
- audio/m4a
- audio/x-m4a
- audio/aac

## Core API Groups

- /api/auth
- /api/pets
- /api/reports
- /api/appointments
- /api/vaccinations
- /api/adoptions
- /api/donations
- /api/nutrition
- /api/ocr
- /api/ai

AI endpoints:

- POST /api/ai/emotion (multipart: audio)
- POST /api/ai/eye-disease (multipart: image)
- POST /api/ai/breed (multipart: image)
- GET /api/ai/predictions

## Database

- SQL schema: backend/db/schema.sql
- Main provider: Supabase PostgreSQL

## Tech Stack

- Frontend: Expo, React Native, React Navigation, Axios, NativeWind
- Backend: Express 5, Supabase JS, JWT, Multer, Nodemailer
- AI: Flask, TensorFlow, TensorFlow Hub, librosa, scikit-learn, joblib

## Notes

- Keep backend and ai-services running together for AI features.
- If frontend gets auth errors on AI routes, verify user login token is present.
- If mobile device cannot reach API, use LAN IP instead of localhost in frontend/.env.

## License

MIT
