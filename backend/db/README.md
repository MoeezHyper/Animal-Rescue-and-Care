# Database (Supabase PostgreSQL)

The backend reaches the database only through the Supabase **service_role** key.
Every table has Row Level Security enabled and **no policies**, so the public
anon key cannot read or write any table. Keep it that way: add new tables with
`ENABLE ROW LEVEL SECURITY` and a `GRANT ... TO service_role`.

## Files

| File | Purpose |
|------|---------|
| `schema.sql` | The complete current schema (tables, constraints, indexes, triggers, functions, RLS, grants). Use it for a **new** project only. |
| `migrations/002_ocr_reports_appointments.sql` | Medical records (OCR), street reports and timeline, vet profiles, availability and appointments. |
| `migrations/003_vaccination_adoption_donation.sql` | Vaccinations, adoption, donations and fundraising. |
| `migrations/004_schema_hardening.sql` | Drops unused columns, sets FK `ON DELETE` rules, adds NOT NULL and CHECK constraints, `updated_at` triggers and indexes, and hardens `handle_new_user`. |

The migrations are the change history. Every migration is safe to re-run.

## Fresh database (new Supabase project)

1. Open the Supabase dashboard, go to the SQL editor, paste all of `schema.sql` and run it.
2. Create the storage bucket named in `SUPABASE_BUCKET` (public read).
3. To make a user an admin, run `UPDATE public.users SET role = 'admin' WHERE email = '...'`.
   Sign-up never grants admin.

Do **not** run the migrations after `schema.sql`, because it already includes them.
Re-running 004 does no harm, though.

## Existing database (upgrade)

Run the migrations that have not been applied yet, **in order**, in the SQL editor:

1. `002_ocr_reports_appointments.sql`
2. `003_vaccination_adoption_donation.sql`
3. `004_schema_hardening.sql`

004 runs in a single transaction, so if anything fails nothing is applied. It also
never fails because of existing rows:
- If a column still contains NULLs, it stays nullable.
- If existing rows break a CHECK, the CHECK is left `NOT VALID`. It still applies to new writes.

Both cases show up as a `NOTICE` in the output. Each migration ends with
`NOTIFY pgrst, 'reload schema'` so the API picks up the changes immediately.

## Tables

| Table | What it holds |
|-------|---------------|
| `users` | Profile for each Supabase Auth account: name, email, role (`user`/`vet`/`ngo`/`admin`). The `handle_new_user` trigger creates it. |
| `pets` | Pets owned by users. Deleting the owner deletes the pets. |
| `ai_predictions` | Results of the emotion, eye-disease and breed models (confidence 0–100), per user and optionally per pet. |
| `medical_records` | Uploaded vet documents with OCR text and structured fields. |
| `street_reports` | Stray or injured animal reports with location, urgency and status. Kept when the reporter is deleted. |
| `report_updates` | Timeline of status changes and notes on a street report. |
| `vet_profiles` | Public profile for a vet user: clinic, fee, bio. |
| `vet_availability` | Weekly bookable hours for each vet. |
| `appointments` | Vet bookings with consultation details. One active booking per vet slot. |
| `vaccinations` | Vaccination history and next due dates per pet. |
| `adoption_listings` | Animals posted for adoption. |
| `adoption_requests` | Applications to adopt a listing. One active application per person per listing. |
| `fundraising_campaigns` | Donation campaigns with a goal amount. |
| `donations` | Donations in PKR (a NULL campaign means the general fund). Kept when the donor is deleted. |
| `fund_utilizations` | How campaign money was spent. |
| `nutrition_logs` | Daily food entries per pet: quantity, calories, macros. |

## Deleting a user

`public.users.id` references `auth.users` with `ON DELETE CASCADE`, so deleting
an account in Supabase Auth removes the profile. After that:

- **Removed with the user:** pets (and everything that belongs to those pets),
  AI predictions, uploaded medical records, the user's appointments as owner,
  adoption listings and applications, vet profile and availability.
- **Kept, with the user reference set to NULL:** street reports (reporter or
  assignee), report timeline entries, appointments and vaccinations recorded by a
  vet, donations, campaigns, fund utilizations, and `adopted_by` on listings.
