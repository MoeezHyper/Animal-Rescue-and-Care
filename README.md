# Integrated Animal Welfare and Rescue System

A mobile platform for pet owners, vets, NGOs and admins. It covers everyday pet care, AI health checks, rescuing street animals, adoption and fundraising. It was built as a Final Year Project.

- **App:** React Native (Expo SDK 55)
- **API:** Node.js / Express 5
- **Database, auth and storage:** Supabase
- **AI service:** Python / Flask

```text
Animal-Rescue-and-Care/
├── frontend/       # Expo React Native app (Android; iOS experimental)
├── backend/        # Express API: Supabase DB, auth checks, file storage
├── ai-services/    # Flask AI service: emotion, eye disease, breed, OCR
├── scripts/        # One-command setup and start
├── demo-assets/    # Sample photos and vet reports for trying the app
└── docs/           # Technical documentation
```

## Modules

| # | Module | What it does |
|---|--------|--------------|
| 1 | Authentication | Email and password, Google sign-in, password reset, and roles (user, vet, NGO, admin) |
| 2 | Pet emotion detection | Records a cat or dog sound and predicts the emotion |
| 3 | Eye disease detection | Detects eye conditions from a photo |
| 4 | Breed detection | Identifies a cat's or dog's breed from a photo |
| 5 | Pet health dashboard | Pet profiles, health status and AI results history |
| 6 | Nutrition tracking | Daily meal logs and weekly summaries |
| 7 | Medical records (OCR) | Upload a photo or PDF of a vet report; the text is extracted and saved |
| 8 | Street animal reporting | Report an animal with a photo and GPS location; NGOs accept, track and resolve it |
| 9 | Vet appointments | Vet profiles and availability, booking, confirmation, and reminders |
| 10 | Vaccination management | Vaccination schedules, records with certificates, and due-date reminders |
| 11 | Adoption | Animals listed for adoption, applications, and approval workflow |
| 12 | Donations and fundraising | General donations and NGO campaigns with progress, through a **test-mode** payment gateway |

Each role sees its own dashboard: pet owner, vet, NGO, or admin.

## AI models

All models are in `ai-services/models/` and run locally on the CPU.

| Feature | Model |
|---------|-------|
| Emotion (cat and dog) | YAMNet audio embeddings (TensorFlow Hub) and a scikit-learn classifier (`*_emotion_model.pkl`). A Keras species check comes first (`audio_classifier.keras`). |
| Eye disease (cat and dog) | YOLOv8 (`cat_eyes_disease.pt`, `dog_eyes_disease.pt`) |
| Breed | YOLOv8 cat/dog detection and breed classification (`cat_dog_detection.pt`, `pet_breed.pt`) |
| OCR | RapidOCR (ONNX Runtime), plus PyMuPDF for PDFs |

If a model can't load or a check fails, the service returns an error. It never returns made-up results.

## Prerequisites

- **Node.js 20.19+** and npm
- **Python 3.10–3.12**. 3.11 is recommended; TensorFlow 2.16 doesn't support 3.13.
- A **Supabase** project
- **Android Studio** with an emulator (the project is developed on a Pixel 7a AVD) and **JDK 17**, or an Android phone

## Setup

### 1. Install everything

```bash
npm install
```

The root install runs `scripts/setup.js`. It installs `backend/` and `frontend/`, then creates `ai-services/venv` and installs the Python requirements.

- To skip the large AI install, use `SKIP_AI=1 npm install`. Install it later with `npm run setup:ai`.
- To re-run one part only, use `npm run setup:backend`, `setup:frontend` or `setup:ai`.

### 2. Supabase

1. **Database:**
   - For a **new** project, run `backend/db/schema.sql` in the SQL Editor.
   - To upgrade an **existing** one, run the files in `backend/db/migrations/` in order.

   Details are in [backend/db/README.md](backend/db/README.md).
2. **Storage:** create a **public** bucket named `animal-rescue`, or whatever you set as `SUPABASE_BUCKET`.
3. **Authentication → URL Configuration:** add `animalrescue://**` to the Redirect URLs. Sign-up confirmation, password reset and Google sign-in all need it.
4. **Google sign-in (optional):** enable the Google provider under Authentication → Providers.
5. **Admin:** sign-up never grants admin. Promote a user in SQL:
   ```sql
   UPDATE public.users SET role = 'admin' WHERE email = 'you@example.com';
   ```

Row Level Security is on for every table, with no policies. Only the backend, using the service-role key, can read or write data.

### 3. Environment files

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

**`backend/.env`**

| Variable | Value |
|----------|-------|
| `PORT` | `5000` |
| `SUPABASE_URL` | Your project URL |
| `SUPABASE_SERVICE_KEY` | The **service_role** key. Server only; never put it in the app. |
| `SUPABASE_BUCKET` | `animal-rescue` |
| `FLASK_AI_URL` | `http://localhost:5001` |
| `CORS_ORIGINS` | Optional, comma-separated |
| `TRUST_PROXY` | `1` behind exactly one reverse proxy (Render, ngrok), so rate limits see the real client IP |
| `RATE_LIMIT_*`, `RL_*`, `AUTH_*` | Optional rate-limit tuning; see [Rate limiting](#rate-limiting) |

**`frontend/.env`**

| Variable | Value |
|----------|-------|
| `EXPO_PUBLIC_SUPABASE_URL` | Your project URL |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | The **anon** (public) key |
| `EXPO_PUBLIC_API_URL` | One of the addresses below |

Values for `EXPO_PUBLIC_API_URL`:
- **Android emulator:** `http://10.0.2.2:5000/api`
- **Physical phone:** `http://<your-PC-LAN-IP>:5000/api`. The phone must be on the same Wi-Fi, and port 5000 must be allowed through the firewall.

Restart Expo after changing `EXPO_PUBLIC_*` values. They are built into the app bundle.

## Run

```bash
npm start
```

This one command:
- Starts the **backend** (port 5000) and the **AI service** (port 5001), with tagged log lines.
- **Boots the Android emulator** if none is running, and sets its location to Islamabad.
- Starts **Expo** and opens the app on the emulator.

Options:
- Use `NO_EMULATOR=1 npm start` to skip the emulator, or `AVD=<name> npm start` to pick one.
- Press **Ctrl+C** to stop the services. The emulator stays open.

Run a single part with `npm run backend`, `npm run ai` or `npm run frontend`.

Health checks: <http://localhost:5000/health> and <http://localhost:5001/health>

> The first launch of a debug build on the emulator can take a minute or two while the JavaScript bundle loads.

## Trying the features

- **Demo files** in `demo-assets/`:
  - `stray-dog.jpg` for street reports.
  - `vet-report-bruno.png`, `vet-report-phone-photo.jpg` and `vet-report-scanned.pdf` for OCR.

  Push them to the emulator's gallery with `adb push <file> /sdcard/Pictures/`.
- **Test payments.** No real money is ever charged.

  | Method | Number | Result |
  |--------|--------|--------|
  | Card | `4242 4242 4242 4242` | Success |
  | Card | `4000 0000 0000 0002` | Declined |
  | Card | Any other valid card number | Success |
  | JazzCash / Easypaisa | `03XXXXXXXXX` | Success |
  | JazzCash / Easypaisa | Any number ending in `0000` | Fails |

  The app stores only the last 4 digits.
- **Roles.** Pick User, Vet or NGO at sign-up, or make an account admin with the SQL above. Each role opens its own dashboard.

## iOS (experimental)

The app is developed and tested on **Android**. Building for iOS needs Xcode on macOS. For Windows, there is a free, unofficial route:

1. The GitHub Actions workflow [`.github/workflows/ios-ipa.yml`](.github/workflows/ios-ipa.yml) builds an ad-hoc signed `.ipa` on a GitHub-hosted Mac.
   - It needs the `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` repository secrets.
   - Start it from **Actions → iOS .ipa (emulator) → Run workflow**.
2. The `.ipa` runs in the [ASoftware iOS 16](https://github.com/alpersamur3/asoft-ios) emulator on Windows. That emulator is a research preview, not an Apple product. It reaches the PC's backend at `10.0.2.2`, the same as the Android emulator.

The ad-hoc build won't install on a real iPhone. Doing that needs Apple signing.

## API

Sign-up, login and password reset happen in the app directly with Supabase Auth. All API routes are under `/api` and need the Supabase access token (`Authorization: Bearer <token>`). The only exception is `GET /api/auth/email-available`.

| Route | Purpose |
|-------|---------|
| `/api/auth` | Current profile and role (`/me`), role sync, email availability |
| `/api/pets` | Pets and health data |
| `/api/ai` | `POST /emotion` (audio), `POST /eye-disease`, `POST /breed` (image), `GET /predictions` |
| `/api/ocr` | Medical record upload and extraction |
| `/api/nutrition` | Meal logs and summaries |
| `/api/reports` | Street animal reports and their timeline |
| `/api/vets`, `/api/appointments` | Vet profiles, availability, bookings |
| `/api/vaccinations` | Vaccination schedules and records |
| `/api/adoptions` | Adoption listings and applications |
| `/api/donations` | Donations and campaigns |
| `/api/admin` | Admin dashboard and management |

### Rate limiting

The backend limits requests in memory (one process; counters reset on restart) in four layers. A blocked request gets status `429` with `Retry-After` and the body `{ "success": false, "code": "RATE_LIMITED", "message": "...", "retryAfter": <seconds> }`. Requests that pass a per-user or endpoint limiter carry `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and `RateLimit-Policy` headers; when several limiters apply, the most constraining one sets them. Limits use a token bucket (GCRA): a full bucket allows the whole limit at once, then refills steadily. Blocked requests use up no quota.

| Layer | Key | Default limit | Notes |
|-------|-----|---------------|-------|
| L1 flood guard | IP | 1000 per 10 s, 5000 per min | Runs before body parsing, auth and uploads. Generous, because many phones can share one carrier IP. An IPv6 client is keyed by its /64, so rotating addresses inside it gives no new budget. Health probes (`GET`/`HEAD /health` without a body) are never limited. |
| L2 failed sign-in | IP | 30 per min, 100 per 15 min | Counts only tokens Supabase Auth rejected. Missing, malformed and expired tokens get a `401` locally without a Supabase call, and rejected tokens are remembered for 5 minutes. Tokens already verified on the server are exempt. |
| L3 per user: reads (`GET`) | user | 60 per 10 s, 240 per min | Vet and NGO x1.5, admin x2. Covers every signed-in route. |
| L3 per user: writes | user | 15 per 10 s, 60 per min | Vet and NGO x1.5, admin x2. `PUT /api/notifications/read-state` is exempt (it has its own limit). |
| L3 per user: uploads (multipart) | user | 15 per 10 s, 45 per min; at most 3 in flight | No role multiplier. Checked before the upload is read. |
| L4 endpoints | user (email check: IP) | AI 20/min, OCR 10/min, donations 20/min, reports 10 per 10 min, inbox read state 60/min, email check 10/min | |

Settings (`backend/.env`, all optional, read at startup):

| Variable | Default | Meaning |
|----------|---------|---------|
| `RATE_LIMIT_DISABLED` | `0` | `1` turns every limiter off (a warning is logged; a loud one in production). The local token checks stay on. |
| `RATE_LIMIT_MULTIPLIER` | `1` | Scales every limit (for load tests and end-to-end runs, e.g. `10`). |
| `RATE_LIMIT_LOG` | `1` | `0` silences the block log lines and the 60 s summary. Logs carry only the user id or IP, never tokens, emails or query strings. |
| `RATE_LIMIT_DEBUG_IP` | `0` | `1` logs `req.ip` and the number of `X-Forwarded-For` hops for the first 20 requests, to check `TRUST_PROXY` after a deploy. |
| `RL_MAX_KEYS` | `20000` | Most keys one limiter keeps (L1: twice this). The oldest are evicted first. |
| `RL_IP_10S` / `RL_IP_60S` | `1000` / `5000` | L1 |
| `RL_AUTHFAIL_60S` / `RL_AUTHFAIL_15M` | `30` / `100` | L2 |
| `AUTH_JWT_PRECHECK` | `1` | Reject tokens that are not a well-formed, unexpired JWT before calling Supabase. |
| `AUTH_NEG_CACHE_SECONDS` | `300` | How long a token Supabase rejected is answered locally (`0` = off). |
| `RL_READ_10S` / `RL_READ_60S` | `60` / `240` | L3 reads |
| `RL_WRITE_10S` / `RL_WRITE_60S` | `15` / `60` | L3 writes |
| `RL_UPLOAD_10S` / `RL_UPLOAD_60S` | `15` / `45` | L3 uploads |
| `RL_UPLOAD_CONCURRENCY` | `3` | Uploads in flight per user (`0` = off) |
| `RL_STAFF_MULTIPLIER` / `RL_ADMIN_MULTIPLIER` | `1.5` / `2` | Read and write multipliers for vet/NGO and admin |
| `RL_EMAIL_CHECK_60S`, `RL_AI_60S`, `RL_OCR_60S`, `RL_DONATION_60S`, `RL_REPORT_10M`, `RL_READSTATE_60S` | `10`, `20`, `10`, `20`, `10`, `60` | L4 |
| `HEALTH_DETAIL_CACHE_MS` | `5000` | `/health?detail=1` is never limited, so its database and AI-service checks are shared by concurrent requests and reused for this long (`0` = no reuse). |

Invalid values fall back to the default with a warning. On Render, `TRUST_PROXY=1` is right only if exactly one proxy sits in front of the app; check with `RATE_LIMIT_DEBUG_IP=1` once after deploying. Never use `TRUST_PROXY=true`: it trusts every `X-Forwarded-For` entry, so a client could pick its own IP and dodge every per-IP limit (the server logs a warning).

The backend forwards files to the Flask service. Flask's routes are `/predict/emotion[/cat|/dog]`, `/predict/eye-disease/{cat|dog}`, `/predict/breed[/cat|/dog]` and `/ocr/extract`.

## Tech stack

- **App:** Expo SDK 55, React Native 0.83, React Navigation, Reanimated 4, react-native-svg, Axios, expo-notifications, expo-location, expo-image-picker, expo-audio, Supabase JS
- **Backend:** Express 5, Supabase JS (service role), Multer, Helmet, in-memory rate limiting
- **AI:** Flask, TensorFlow 2.16 and TensorFlow Hub (YAMNet), scikit-learn, Ultralytics YOLOv8, librosa, RapidOCR (ONNX Runtime), PyMuPDF
- **Data:** Supabase PostgreSQL, Auth and Storage

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "Network error" in the app | Check the backend is running. On a phone, check that `EXPO_PUBLIC_API_URL` uses the PC's LAN IP. |
| Every request fails and the Supabase host doesn't resolve | Free Supabase projects pause after about a week of inactivity. Restore the project from the dashboard. |
| AI features return "model unavailable" | Check the AI service is running at <http://localhost:5001/health>. Re-run `npm run setup:ai`. |
| Emulator shows the wrong location | `npm start` sets it to Islamabad. Otherwise set it in the emulator's Extended controls → Location. |

## License

MIT
