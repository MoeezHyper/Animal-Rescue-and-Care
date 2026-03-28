# 🐾 Animal Rescue & Care

A full-stack mobile application built with **React Native (Expo)**, **Node.js/Express**, and **Flask** AI services — covering 12 modules for pet care, street animal rescue, AI health detection, adoption, donations, and more.

---

## 📁 Project Structure

```
Animal Rescue & Care/
├── frontend/          # React Native (Expo) — mobile app
├── backend/           # Node.js + Express — REST API
└── ai-services/       # Python Flask — AI/ML inference
```

---

## ⚙️ Prerequisites

| Tool | Version |
|------|---------|
| Node.js | ≥ 18.x |
| npm | ≥ 9.x |
| Python | ≥ 3.9 |
| Expo CLI | `npm install -g expo-cli` |
| Expo Go | App on your phone (iOS/Android) |

---

## 🗄️ Database Setup (Supabase)

1. Create a free project at [supabase.com](https://supabase.com)
2. Open **SQL Editor** and paste the contents of `backend/db/schema.sql`
3. Run it to create all tables
4. Copy your **Project URL** and **anon key** for `.env`

---

## ☁️ Cloudinary Setup

1. Create account at [cloudinary.com](https://cloudinary.com)
2. Copy **Cloud Name**, **API Key**, **API Secret** for `.env`

---

## 🔧 Environment Configuration

### Backend

```bash
cd backend
cp .env.example .env
# Fill in SUPABASE_URL, SUPABASE_SERVICE_KEY, JWT_SECRET, Cloudinary keys
```

### Frontend

```bash
cd frontend
cp .env.example .env
# Fill in EXPO_PUBLIC_API_URL (use your machine's LAN IP, e.g. http://192.168.1.5:5000/api)
# Fill in EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY
```

> ⚠️ **Important for mobile**: Use your actual LAN IP address (not `localhost`) in `EXPO_PUBLIC_API_URL` so your phone can reach the backend server.

---

## 🚀 Running the Project

### 1. Start the Backend

```bash
cd backend
npm install
npm run dev
```
✅ API available at `http://localhost:5000`  
✅ Health check: `GET http://localhost:5000/health`

### 2. Start the Flask AI Service

```bash
cd ai-services
pip install -r requirements.txt
.\venv\Scripts\activate
python app.py
```
✅ Flask AI available at `http://localhost:5001`  
✅ Health check: `GET http://localhost:5001/health`

### 3. Start the Frontend

```bash
cd frontend
npm install
npx expo run:android
```
✅ Scan the QR code with **Expo Go** on your phone  
✅ Or press `a` for Android emulator / `i` for iOS simulator

---

## 📱 App Modules

| # | Module | Status |
|---|--------|--------|
| 1 | 🔐 User Authentication (Register / Login / Google OAuth) | ✅ |
| 2 | 😺 Pet Emotion Detection (Audio AI) | ✅ |
| 3 | 👁️ Eye Disease Detection (Image AI) | ✅ |
| 4 | 🐶 Breed Detection (Image AI) | ✅ |
| 5 | 🐾 Pet Health Dashboard | ✅ |
| 6 | 🥗 Nutrition & Calorie Tracking | ✅ |
| 7 | 📄 OCR Medical Records | ✅ |
| 8 | 📍 Street Animal Reporting (GPS) | ✅ |
| 9 | 🩺 Veterinary Appointments | ✅ |
| 10 | 💉 Vaccination Management | ✅ |
| 11 | 🏠 Pet Adoption Platform | ✅ |
| 12 | 💰 Donation System | ✅ |

### Role-Based Dashboards
- 👤 **User** — Full feature access, pet management
- 🛡️ **Admin** — Donation analytics, report management
- 🩺 **Vet** — Appointment management
- 🏢 **NGO** — Street animal case management

---

## 🤖 AI Integration

The Flask service (`ai-services/app.py`) currently returns **mock responses** that are structurally identical to real model outputs. This lets you develop and test the full UI without needing trained model weights.

### To integrate real models:

1. **Eye Disease CNN** (TensorFlow/Keras):
   ```python
   import tensorflow as tf
   model = tf.keras.models.load_model('models/eye_disease_model.h5')
   # See /predict/eye-disease in app.py for integration point
   ```

2. **Emotion Detection** (librosa + TensorFlow):
   ```python
   import librosa
   y, sr = librosa.load(audio_path)
   mfccs = librosa.feature.mfcc(y=y, sr=sr, n_mfcc=40)
   # See /predict/emotion in app.py for integration point
   ```

3. **Breed Detection** (MobileNetV2/EfficientNet):
   - Fine-tune on Stanford Dogs + Oxford Pets dataset via Google Colab
   - Save `.h5` model to `ai-services/models/`

4. **OCR** (Tesseract):
   ```bash
   pip install pytesseract
   # Install Tesseract: https://github.com/UB-Mannheim/tesseract/wiki
   ```
   ```python
   import pytesseract
   from PIL import Image
   text = pytesseract.image_to_string(Image.open(image_path))
   ```

---

## 🔌 API Reference

### Authentication
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Register new user |
| POST | `/api/auth/login` | Login |
| POST | `/api/auth/google` | Google OAuth |
| POST | `/api/auth/forgot-password` | Send reset email |
| POST | `/api/auth/reset-password` | Reset password |
| GET | `/api/auth/me` | Get current user |

### AI Endpoints
| Method | Endpoint | Body |
|--------|----------|------|
| POST | `/api/ai/emotion` | `audio` (multipart) |
| POST | `/api/ai/eye-disease` | `image` (multipart) |
| POST | `/api/ai/breed` | `image` (multipart) |
| GET | `/api/ai/predictions` | Query params: `pet_id`, `type` |

### Core Resources
| Resource | Endpoints |
|----------|-----------|
| Pets | `GET/POST /api/pets`, `GET/PUT/DELETE /api/pets/:id` |
| Reports | `GET/POST /api/reports`, `PATCH /api/reports/:id/status` |
| Appointments | `GET/POST /api/appointments`, `GET /api/appointments/vets` |
| Vaccinations | `GET /api/vaccinations/:pet_id`, `POST /api/vaccinations` |
| Adoptions | `GET/POST /api/adoptions`, `POST /api/adoptions/request` |
| Donations | `POST /api/donations`, `GET /api/donations/stats` |
| Nutrition | `GET/POST /api/nutrition/:pet_id`, `GET /api/nutrition/foods` |
| OCR Records | `GET /api/ocr/:pet_id`, `POST /api/ocr/upload` |

---

## 🛠️ Tech Stack

### Frontend
- React Native (Expo SDK 52)
- NativeWind (Tailwind CSS)
- React Navigation (Stack + Bottom Tabs)
- Expo AV (audio recording)
- Expo Image Picker (photo capture)
- Expo Location (geo-tagging)
- Expo Secure Store (JWT storage)
- Axios

### Backend
- Node.js + Express 5
- Supabase (PostgreSQL)
- Cloudinary (media storage)
- JWT authentication
- Multer (file uploads)
- Nodemailer (email)
- Helmet + CORS

### AI Service
- Python Flask
- librosa (audio processing)
- Pillow (image processing)
- Tesseract OCR (via pytesseract)
- TensorFlow/Keras (model inference)

---

## 🔑 Environment Variables Reference

### `backend/.env`
```env
PORT=5000
JWT_SECRET=your_strong_secret_here
SUPABASE_URL=https://xxx.supabase.co
SUPABASE_SERVICE_KEY=your_service_key
CLOUDINARY_CLOUD_NAME=your_cloud
CLOUDINARY_API_KEY=your_key
CLOUDINARY_API_SECRET=your_secret
EMAIL_USER=your_email@gmail.com
EMAIL_PASS=your_app_password
FLASK_AI_URL=http://localhost:5001
```

### `frontend/.env`
```env
EXPO_PUBLIC_API_URL=http://192.168.x.x:5000/api
EXPO_PUBLIC_SUPABASE_URL=https://xxx.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your_anon_key
```

---

## 📄 License
MIT
