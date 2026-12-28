# Integrated Animal Welfare and Rescue System

A mobile platform for pet owners, vets, NGOs and admins. It covers everyday pet care, AI health checks, rescuing street animals, adoption and fundraising. It was built as a Final Year Project.

- **App:** React Native (Expo SDK 55)
- **API:** Node.js / Express 5
- **Database, auth and storage:** Supabase
- **AI:** runs on the phone itself (TensorFlow Lite and ML Kit); no AI server is needed

```text
Animal-Rescue-and-Care/
├── frontend/       # Expo React Native app (Android; iOS experimental)
├── backend/        # Express API: Supabase DB, auth checks, file storage
├── scripts/        # One-command setup and start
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

Every scan and every vet report is processed **on the phone**, also without internet. The app then uploads the photo, sound or document with its result, and the backend checks and stores it.

| Feature | On the phone |
|---------|--------------|
| Emotion (cat and dog) | YAMNet audio embeddings and a random forest classifier per species. A cat/dog sound check comes first. |
| Eye disease (cat and dog) | YOLOv8, one model per species, after a cat/dog check |
| Breed | YOLOv8 cat/dog detection and breed detection |
| Medical records (OCR) | ML Kit text recognition. PDFs with a text layer are read directly. |

- The models are in `frontend/assets/models/`, and the code that runs them is in `frontend/src/ondevice/` and `frontend/modules/ondevice-ai/`.
- If the phone can't finish a check, the app says so. It never shows made-up results. A vet report that can't be read is still saved, so it can be read again or filled in by hand.
- The original trained models (`.pt`, `.keras`, `.pkl`) and the Python code that turned them into the phone versions were in `ai-services/`, which has been removed. They are still in the Git history: `git checkout 2e95be5 -- ai-services` brings them back. Code comments that mention `ai-services/` refer to that version.

## Prerequisites

- **Node.js 20.19+** and npm
- A **Supabase** project
- **Android Studio** with an emulator (the project is developed on a Pixel 7a AVD) and **JDK 17**, or an Android phone

## Setup

### 1. Install everything

```bash
npm install
```

The root install runs `scripts/setup.js`, which installs `backend/` and `frontend/`. To re-run one part only, use `npm run setup:backend` or `npm run setup:frontend`.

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

Row Level Security is on for every table, with no policies. Only the backend, using the secret key, can read or write data.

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
| `SUPABASE_SERVICE_KEY` | A **secret** key (`sb_secret_...`). Server only; never put it in the app. |
| `SUPABASE_BUCKET` | `animal-rescue` |
| `CORS_ORIGINS` | Optional, comma-separated |
| `TRUST_PROXY` | `1` behind exactly one reverse proxy (Render, ngrok), so rate limits see the real client IP |
| `RATE_LIMIT_*`, `RL_*`, `AUTH_*` | Optional rate-limit tuning; see [Rate limiting](#rate-limiting) |

**`frontend/.env`**

| Variable | Value |
|----------|-------|
| `EXPO_PUBLIC_SUPABASE_URL` | Your project URL |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | The **publishable** key (`sb_publishable_...`). Safe to ship in the app |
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
- Starts the **backend** (port 5000), with tagged log lines.
- **Boots the Android emulator** if none is running, and sets its location to Islamabad.
- Starts **Expo** and opens the app on the emulator.

Options:
- Use `NO_EMULATOR=1 npm start` to skip the emulator, or `AVD=<name> npm start` to pick one.
- Press **Ctrl+C** to stop both. The emulator stays open.

Run a single part with `npm run backend` or `npm run frontend`.

Health check: <http://localhost:5000/health>

> The first launch of a debug build on the emulator can take a minute or two while the JavaScript bundle loads.

## Trying the features

- **Sample files** in `frontend/src/ondevice/__fixtures__/`:
  - `dog_stray.jpg` for street reports.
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
   - It needs the `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` repository secrets.
   - Start it from **Actions → iOS .ipa (emulator) → Run workflow**.
2. The `.ipa` runs in the [ASoftware iOS 16](https://github.com/alpersamur3/asoft-ios) emulator on Windows. That emulator is a research preview, not an Apple product. It reaches the PC's backend at `10.0.2.2`, the same as the Android emulator.

The ad-hoc build won't install on a real iPhone. Doing that needs Apple signing.

## API

Sign-up, login and password reset happen in the app directly with Supabase Auth. All API routes are under `/api` and need the Supabase access token (`Authorization: Bearer <token>`). The only exception is `GET /api/auth/email-available`.

| Route | Purpose |
|-------|---------|
| `/api/auth` | Current profile and role (`/me`), role sync, email availability |
| `/api/pets` | Pets and health data |
| `/api/ai` | Saves scans made on the phone: `POST /emotion` (audio), `POST /eye-disease`, `POST /breed` (image), each with the result in `device_result`. `GET /predictions` lists them. |
| `/api/ocr` | Medical records: upload with the text the phone read (`device_ocr`), list, edit, read again |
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
| `HEALTH_DETAIL_CACHE_MS` | `5000` | `/health?detail=1` is never limited, so its database check is shared by concurrent requests and reused for this long (`0` = no reuse). |

Invalid values fall back to the default with a warning. On Render, `TRUST_PROXY=1` is right only if exactly one proxy sits in front of the app; check with `RATE_LIMIT_DEBUG_IP=1` once after deploying. Never use `TRUST_PROXY=true`: it trusts every `X-Forwarded-For` entry, so a client could pick its own IP and dodge every per-IP limit (the server logs a warning).

## Tech stack

- **App:** Expo SDK 55, React Native 0.83, React Navigation, Reanimated 4, react-native-svg, Axios, expo-notifications, expo-location, expo-image-picker, expo-audio, Supabase JS
- **Backend:** Express 5, Supabase JS (service role), Multer, Helmet, in-memory rate limiting
- **AI (on the phone):** TensorFlow Lite, ML Kit text recognition, PDFBox (Android) and PDFKit (iOS), in a local Expo module
- **AI (training and export, not used at run time):** TensorFlow 2.16, Ultralytics YOLOv8, scikit-learn, librosa
- **Data:** Supabase PostgreSQL, Auth and Storage

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "Network error" in the app | Check the backend is running. On a phone, check that `EXPO_PUBLIC_API_URL` uses the PC's LAN IP. |
| Every request fails and the Supabase host doesn't resolve | Free Supabase projects pause after about a week of inactivity. Restore the project from the dashboard. |
| A scan says "Update Needed" | The AI runs in a native module, which Expo Go doesn't have. Use the released app or a development build. |
| Emulator shows the wrong location | `npm start` sets it to Islamabad. Otherwise set it in the emulator's Extended controls → Location. |

## License

MIT
