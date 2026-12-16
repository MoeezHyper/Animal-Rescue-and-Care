# Live tests (opt-in)

These scripts talk to the **running** backend (`:5000`), the **running** Flask
AI service (`:5001`) and the **real** Supabase project configured in
`backend/.env`. They are not part of `npm test` (that glob only picks up
`tests/**/*.test.js`, which use a fake Supabase and a stub Flask).

| Script | What it checks |
|---|---|
| `deviceParity.live.js` | Server path unchanged (backend `/api/ai/*` and `/api/ocr/upload` == Flask direct for the same file, 45 AI + 6 OCR cases), `device_result` / `device_ocr` rows saved correctly (engine, confidence %, type, pet, `pets.breed`, mixed breed, tampered result rejected), and device submissions never reach Flask. |

Run:

```sh
# start ai-services (Flask) and the backend first
cd backend
node tests/live/deviceParity.live.js
```

Optional overrides: `LIVE_API_URL` (default `http://localhost:5000/api`),
`LIVE_FLASK_URL` (default `http://localhost:5001`).

Data safety: the script creates temporary `zz-test-*@example.com` accounts and
`ZZ` pets, and in a `finally` block deletes every account, pet, prediction,
medical record and stored file those accounts produced. It reports any
leftover rows as a failed check. It never reads or changes other users' data.
