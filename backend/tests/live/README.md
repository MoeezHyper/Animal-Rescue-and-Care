# Live tests (opt-in)

These scripts talk to the **running** backend (`:5000`) and the **real**
Supabase project configured in `backend/.env`. They are not part of `npm test`
(that glob only picks up `tests/**/*.test.js`, which use a fake Supabase).

| Script | What it checks |
|---|---|
| `deviceResults.live.js` | Results sent by the phone are stored correctly: `device_result` / `device_ocr` rows (engine, confidence %, type, pet, `pets.breed`, mixed breed), a tampered or missing result is rejected, and reading a report again (`reprocess`) updates the record. |
| `rateLimit.live.js` | Rate limits on a running backend (see the notes at the top of the file). |

Run:

```sh
# start the backend first
cd backend
node tests/live/deviceResults.live.js
```

Optional override: `LIVE_API_URL` (default `http://localhost:5000/api`).

Data safety: the script creates temporary `zz-test-*@example.com` accounts and
`ZZ` pets, and in a `finally` block deletes every account, pet, prediction,
medical record and stored file those accounts produced. It reports any
leftover rows as a failed check. It never reads or changes other users' data.
