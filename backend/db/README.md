# Database (Supabase PostgreSQL)

The backend reaches the database only through the Supabase **service_role** key.
Every table has Row Level Security enabled and **no policies**, so the public
publishable key cannot read or write any table. Keep it that way: add new tables with
`ENABLE ROW LEVEL SECURITY` and a `GRANT ... TO service_role`.

## Files

| File | Purpose |
|------|---------|
| `schema.sql` | The complete current schema (tables, constraints, indexes, triggers, functions, RLS, grants). Use it for a **new** project only. |
| `migrations/002_ocr_reports_appointments.sql` | Medical records (OCR), street reports and timeline, vet profiles, availability and appointments. |
| `migrations/003_vaccination_adoption_donation.sql` | Vaccinations, adoption, donations and fundraising. |
| `migrations/004_schema_hardening.sql` | Drops unused columns, sets FK `ON DELETE` rules, adds NOT NULL and CHECK constraints, `updated_at` triggers and indexes, and hardens `handle_new_user`. |
| `migrations/005_notifications.sql` | Notifications inbox: `appointments.cancelled_by` / `cancelled_at`, `fundraising_campaigns.goal_reached_at` (backfilled from completed donations) and the `notification_reads` table (read state synced across devices). |
| `migrations/006_region.sql` | Region: `vet_profiles.time_zone` (the zone of a vet's weekly hours) and `street_reports.country_code` (so NGOs see reports from their own country). Optional: until it runs, every vet's hours are Pakistan time and every NGO sees every report. |

The migrations are the change history. Every migration is safe to re-run.

## Fresh database (new Supabase project)

1. Open the Supabase dashboard, go to the SQL editor, paste all of `schema.sql` and run it.
2. Create the storage bucket named in `SUPABASE_BUCKET` (public read).
3. To make a user an admin, run `UPDATE public.users SET role = 'admin' WHERE email = '...'`.
   Sign-up never grants admin.

Do **not** run the migrations after `schema.sql`, because it already includes them.
Re-running 004, 005 or 006 does no harm, though.

## Existing database (upgrade)

Run the migrations that have not been applied yet, **in order**, in the SQL editor:

1. `002_ocr_reports_appointments.sql`
2. `003_vaccination_adoption_donation.sql`
3. `004_schema_hardening.sql`
4. `005_notifications.sql`
5. `006_region.sql`

004 and 005 each run in a single transaction, so if anything fails nothing is applied. It also
never fails because of existing rows:
- If a column still contains NULLs, it stays nullable.
- If existing rows break a CHECK, the CHECK is left `NOT VALID`. It still applies to new writes.

Both cases show up as a `NOTICE` in the output. Each migration ends with
`NOTIFY pgrst, 'reload schema'` so the API picks up the changes immediately.

005 adds only nullable columns and a new table, so it cannot fail on existing
rows. Its backfill sets `goal_reached_at` for campaigns whose completed
donations already reach the goal (a `NOTICE` reports how many). The backend
works before and after 005: until it runs, the inbox keeps the neutral "was
cancelled" wording, shows no "reached its goal" items, and keeps read state on
each phone only. After running it, the backend notices the new columns within
a few minutes; no restart is needed.

006 adds two nullable columns with format checks and one index, and backfills
nothing, so it cannot fail on existing rows. A NULL `time_zone` means
Asia/Karachi and a NULL `country_code` means "unknown, show to every NGO", so
nothing changes for existing vets and reports. The backend works before and
after 006 and notices it within a few minutes.

## Tables

| Table | What it holds |
|-------|---------------|
| `users` | Profile for each Supabase Auth account: name, email, role (`user`/`vet`/`ngo`/`admin`). The `handle_new_user` trigger creates it. |
| `pets` | Pets owned by users. Deleting the owner deletes the pets. |
| `ai_predictions` | Results of the emotion, eye-disease and breed models (confidence 0–100), per user and optionally per pet. |
| `medical_records` | Uploaded vet documents with OCR text and structured fields. |
| `street_reports` | Stray or injured animal reports with location, urgency and status; `country_code` (006) lets NGOs see their own country. Kept when the reporter is deleted. |
| `report_updates` | Timeline of status changes and notes on a street report. |
| `vet_profiles` | Public profile for a vet user: clinic, fee, bio, and `time_zone` (006) for the weekly hours. |
| `vet_availability` | Weekly bookable hours for each vet. |
| `appointments` | Vet bookings with consultation details. One active booking per vet slot. `cancelled_by` / `cancelled_at` record who cancelled. |
| `vaccinations` | Vaccination history and next due dates per pet. |
| `adoption_listings` | Animals posted for adoption. |
| `adoption_requests` | Applications to adopt a listing. One active application per person per listing. |
| `fundraising_campaigns` | Donation campaigns with a goal amount; `goal_reached_at` is set once when completed donations reach it. |
| `donations` | Donations in PKR (a NULL campaign means the general fund). Kept when the donor is deleted. |
| `fund_utilizations` | How campaign money was spent. |
| `nutrition_logs` | Daily food entries per pet: quantity, calories, macros. |
| `notification_reads` | Read state of each user's in-app notifications inbox (read item ids, last seen time). Written only by the backend. |

## Deleting a user

`public.users.id` references `auth.users` with `ON DELETE CASCADE`, so deleting
an account in Supabase Auth removes the profile. After that:

- **Removed with the user:** pets (and everything that belongs to those pets),
  AI predictions, uploaded medical records, the user's appointments as owner,
  adoption listings and applications, vet profile and availability, and the
  notifications read state.
- **Kept, with the user reference set to NULL:** street reports (reporter or
  assignee), report timeline entries, appointments and vaccinations recorded by a
  vet, donations, campaigns, fund utilizations, `adopted_by` on listings, and
  `cancelled_by` on appointments.
