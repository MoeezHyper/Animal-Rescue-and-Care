-- =============================================
-- Migration 004 — Schema hardening
--   A. Drop redundant columns (users.google_id, pets.microchip_id, donations.purpose)
--   B. Defaults and new columns (donations.currency → PKR, pets.updated_at)
--   C. Foreign keys with explicit ON DELETE behaviour
--   D. NOT NULL where the app always sets a value
--   E. Data-integrity CHECK constraints
--   F. updated_at auto-maintenance (one trigger function, one trigger per table)
--   G. Indexes for the real query patterns; drop redundant ones
--   H. handle_new_user() hardening
--   I. RLS (re-asserted), grants, PostgREST reload
--
-- Safe to run more than once: every step checks the catalog first.
-- Runs in one transaction: if any statement fails, nothing is applied.
-- NOT NULL and CHECK steps never fail on existing data: a column that still
-- holds NULLs is left nullable, and a CHECK that existing rows violate is left
-- NOT VALID (enforced for new/updated rows only). Both cases raise a NOTICE.
-- Prerequisites: schema.sql (original) + 002 + 003 already applied.
-- =============================================

BEGIN;

-- =============================================
-- A. DROP REDUNDANT COLUMNS (verified empty and unused by the app)
-- =============================================
-- users.google_id   — Google sign-in goes through Supabase Auth (auth.identities); never written.
-- pets.microchip_id — never shown or entered in the app.
-- donations.purpose — duplicated the campaign title; read it via campaign_id instead.
ALTER TABLE public.users     DROP COLUMN IF EXISTS google_id;
ALTER TABLE public.pets      DROP COLUMN IF EXISTS microchip_id;
ALTER TABLE public.donations DROP COLUMN IF EXISTS purpose;

-- =============================================
-- B. DEFAULTS AND NEW COLUMNS
-- =============================================
-- All money in the app is PKR (donationController CURRENCY = 'PKR').
ALTER TABLE public.donations ALTER COLUMN currency SET DEFAULT 'PKR';

-- pets had no updated_at. Existing rows start with updated_at = created_at.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'pets' AND column_name = 'updated_at'
  ) THEN
    ALTER TABLE public.pets ADD COLUMN updated_at TIMESTAMPTZ DEFAULT NOW();
    UPDATE public.pets SET updated_at = COALESCE(created_at, NOW());
  END IF;
END $$;

-- =============================================
-- C. FOREIGN KEYS WITH EXPLICIT ON DELETE
-- =============================================
-- public.users.id references auth.users ON DELETE CASCADE, so deleting an
-- account deletes the profile row, and every FK to users must then either
-- cascade or let go; the old NO ACTION FKs made the delete fail.
-- For each (table, column): find the existing FK constraint(s) on that column
-- by catalog lookup (names are never assumed), keep it if it already has the
-- wanted target and action, otherwise drop it and add <table>_<column>_fkey.
--
--  pets.owner_id               CASCADE  a pet belongs to its owner (unchanged)
--  ai_predictions.user_id      CASCADE  a user's own analysis history; worthless without the user
--  medical_records.user_id     CASCADE  uploader's documents go with the account. (If a vet uploaded
--                                       for a client's pet, deleting that vet removes the record.)
--  street_reports.reporter_id  SET NULL keep the rescue case and its history after the reporter leaves
--  street_reports.assigned_to  SET NULL case goes back to "unassigned"
--  report_updates.user_id      SET NULL keep the timeline entry, author shown as unknown (unchanged)
--  appointments.owner_id       CASCADE  bookings are the owner's (and their pets cascade anyway)
--  appointments.vet_id         SET NULL keep the pet's consultation history (diagnosis/prescription)
--  vaccinations.vet_id         SET NULL vaccination history belongs to the pet, not the vet
--  vaccinations.added_by       SET NULL same (unchanged)
--  adoption_listings.posted_by CASCADE  a listing without its poster cannot be managed; requests cascade via listing_id
--  adoption_listings.adopted_by SET NULL keep the adoption record (unchanged)
--  adoption_requests.requester_id CASCADE an application is the applicant's personal data
--  donations.donor_id          SET NULL financial records must survive; shown as anonymous
--  fundraising_campaigns.created_by SET NULL campaign and its donations stay (unchanged)
--  fund_utilizations.created_by     SET NULL spending transparency stays (unchanged)
--  vet_profiles.user_id / vet_availability.vet_id CASCADE (unchanged)
-- Pet-owned rows (appointments, vaccinations, medical_records, nutrition_logs,
-- ai_predictions → pets.id) already CASCADE and are re-checked here as well.
DO $$
DECLARE
  spec  TEXT[];
  r     RECORD;
  tbl   REGCLASS;
  ref   REGCLASS;
  code  "char";
  attn  SMALLINT;
  keep  BOOLEAN;
BEGIN
  FOREACH spec SLICE 1 IN ARRAY ARRAY[
    -- table,                 column,          referenced table,        on delete
    ['pets',                  'owner_id',      'users',                 'CASCADE'],
    ['ai_predictions',        'user_id',       'users',                 'CASCADE'],
    ['ai_predictions',        'pet_id',        'pets',                  'CASCADE'],
    ['medical_records',       'user_id',       'users',                 'CASCADE'],
    ['medical_records',       'pet_id',        'pets',                  'CASCADE'],
    ['street_reports',        'reporter_id',   'users',                 'SET NULL'],
    ['street_reports',        'assigned_to',   'users',                 'SET NULL'],
    ['report_updates',        'user_id',       'users',                 'SET NULL'],
    ['report_updates',        'report_id',     'street_reports',        'CASCADE'],
    ['appointments',          'owner_id',      'users',                 'CASCADE'],
    ['appointments',          'vet_id',        'users',                 'SET NULL'],
    ['appointments',          'pet_id',        'pets',                  'CASCADE'],
    ['vaccinations',          'vet_id',        'users',                 'SET NULL'],
    ['vaccinations',          'added_by',      'users',                 'SET NULL'],
    ['vaccinations',          'pet_id',        'pets',                  'CASCADE'],
    ['adoption_listings',     'posted_by',     'users',                 'CASCADE'],
    ['adoption_listings',     'adopted_by',    'users',                 'SET NULL'],
    ['adoption_requests',     'requester_id',  'users',                 'CASCADE'],
    ['adoption_requests',     'listing_id',    'adoption_listings',     'CASCADE'],
    ['donations',             'donor_id',      'users',                 'SET NULL'],
    ['donations',             'campaign_id',   'fundraising_campaigns', 'SET NULL'],
    ['fundraising_campaigns', 'created_by',    'users',                 'SET NULL'],
    ['fund_utilizations',     'created_by',    'users',                 'SET NULL'],
    ['fund_utilizations',     'campaign_id',   'fundraising_campaigns', 'CASCADE'],
    ['nutrition_logs',        'pet_id',        'pets',                  'CASCADE'],
    ['vet_profiles',          'user_id',       'users',                 'CASCADE'],
    ['vet_availability',      'vet_id',        'users',                 'CASCADE']
  ]
  LOOP
    tbl  := format('public.%I', spec[1])::regclass;
    ref  := format('public.%I', spec[3])::regclass;
    code := CASE spec[4] WHEN 'CASCADE' THEN 'c' WHEN 'SET NULL' THEN 'n' END;
    SELECT attnum INTO attn FROM pg_attribute
      WHERE attrelid = tbl AND attname = spec[2] AND NOT attisdropped;
    IF attn IS NULL THEN
      RAISE EXCEPTION 'Column %.% not found', spec[1], spec[2];
    END IF;

    keep := FALSE;
    FOR r IN
      SELECT conname, confrelid, confdeltype FROM pg_constraint
      WHERE conrelid = tbl AND contype = 'f' AND conkey = ARRAY[attn]
      ORDER BY conname
    LOOP
      IF NOT keep AND r.confrelid = ref AND r.confdeltype = code THEN
        keep := TRUE;                       -- already correct: leave it alone
      ELSE
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', tbl, r.conname);
      END IF;
    END LOOP;

    IF NOT keep THEN
      EXECUTE format(
        'ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %s(id) ON DELETE %s',
        tbl, spec[1] || '_' || spec[2] || '_fkey', spec[2], ref, spec[4]);
      RAISE NOTICE 'FK %.% -> % ON DELETE % (re)created', spec[1], spec[2], spec[3], spec[4];
    END IF;
  END LOOP;
END $$;

-- =============================================
-- D. NOT NULL where the backend always provides a value
-- =============================================
-- Applied only if the column currently holds no NULLs (verified on the live DB
-- before writing this migration: all compliant). Columns whose FK is
-- ON DELETE SET NULL (appointments.vet_id, street_reports.reporter_id,
-- donations.donor_id, ...) must stay nullable.
DO $$
DECLARE
  spec TEXT[];
  n    BIGINT;
BEGIN
  FOREACH spec SLICE 1 IN ARRAY ARRAY[
    ['users', 'role'], ['users', 'created_at'], ['users', 'updated_at'],
    ['pets', 'owner_id'], ['pets', 'created_at'], ['pets', 'updated_at'],
    ['ai_predictions', 'user_id'], ['ai_predictions', 'created_at'],
    ['medical_records', 'user_id'], ['medical_records', 'ocr_status'],
    ['medical_records', 'created_at'], ['medical_records', 'updated_at'],
    ['street_reports', 'report_number'], ['street_reports', 'status'], ['street_reports', 'urgency'],
    ['street_reports', 'created_at'], ['street_reports', 'updated_at'],
    ['report_updates', 'created_at'],
    ['appointments', 'pet_id'], ['appointments', 'owner_id'], ['appointments', 'status'],
    ['appointments', 'duration_minutes'], ['appointments', 'created_at'], ['appointments', 'updated_at'],
    ['vaccinations', 'pet_id'], ['vaccinations', 'administered_date'],
    ['vaccinations', 'created_at'], ['vaccinations', 'updated_at'],
    ['adoption_listings', 'posted_by'], ['adoption_listings', 'status'],
    ['adoption_listings', 'is_vaccinated'], ['adoption_listings', 'is_neutered'],
    ['adoption_listings', 'created_at'], ['adoption_listings', 'updated_at'],
    ['adoption_requests', 'listing_id'], ['adoption_requests', 'requester_id'], ['adoption_requests', 'status'],
    ['adoption_requests', 'has_other_pets'], ['adoption_requests', 'has_children'],
    ['adoption_requests', 'created_at'], ['adoption_requests', 'updated_at'],
    ['donations', 'currency'], ['donations', 'status'], ['donations', 'is_anonymous'], ['donations', 'created_at'],
    ['fundraising_campaigns', 'category'], ['fundraising_campaigns', 'status'],
    ['fundraising_campaigns', 'created_at'], ['fundraising_campaigns', 'updated_at'],
    ['fund_utilizations', 'spent_on'], ['fund_utilizations', 'created_at'],
    ['nutrition_logs', 'pet_id'], ['nutrition_logs', 'log_date'], ['nutrition_logs', 'created_at'],
    ['vet_profiles', 'created_at'], ['vet_profiles', 'updated_at'],
    ['vet_availability', 'created_at']
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = spec[1] AND column_name = spec[2] AND is_nullable = 'YES'
    ) THEN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE %I IS NULL', spec[1], spec[2]) INTO n;
      IF n = 0 THEN
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET NOT NULL', spec[1], spec[2]);
      ELSE
        RAISE NOTICE 'Skipped NOT NULL on %.%: % row(s) are NULL', spec[1], spec[2], n;
      END IF;
    END IF;
  END LOOP;
END $$;

-- =============================================
-- E. DATA-INTEGRITY CHECK CONSTRAINTS
-- =============================================
-- Each is added NOT VALID (no table scan, enforced for all new writes), then
-- VALIDATEd only if no existing row violates it. Live data was probed before
-- writing this migration: every constraint below has 0 violating rows.
-- NULLs pass a CHECK, so optional columns stay optional.
DO $$
DECLARE
  spec TEXT[];
  n    BIGINT;
  tbl  REGCLASS;
BEGIN
  FOREACH spec SLICE 1 IN ARRAY ARRAY[
    -- table,                 constraint name,                          expression
    ['users',                 'users_name_not_blank',                   'char_length(btrim(name)) > 0'],
    ['users',                 'users_email_format',                     'email ~ ''^[^@[:space:]]+@[^@[:space:]]+$'''],
    ['pets',                  'pets_name_not_blank',                    'char_length(btrim(name)) > 0'],
    ['pets',                  'pets_age_years_nonneg',                  'age_years >= 0'],
    ['pets',                  'pets_weight_kg_nonneg',                  'weight_kg >= 0'],
    ['ai_predictions',        'ai_predictions_confidence_range',        'confidence BETWEEN 0 AND 100'],
    ['street_reports',        'street_reports_latitude_range',          'latitude BETWEEN -90 AND 90'],
    ['street_reports',        'street_reports_longitude_range',         'longitude BETWEEN -180 AND 180'],
    ['street_reports',        'street_reports_coords_pair',             '(latitude IS NULL) = (longitude IS NULL)'],
    ['appointments',          'appointments_duration_positive',         'duration_minutes > 0'],
    ['vaccinations',          'vaccinations_vaccine_name_not_blank',    'char_length(btrim(vaccine_name)) > 0'],
    ['vaccinations',          'vaccinations_due_after_administered',    'next_due_date IS NULL OR administered_date IS NULL OR next_due_date > administered_date'],
    ['adoption_listings',     'adoption_listings_pet_name_not_blank',   'char_length(btrim(pet_name)) > 0'],
    ['adoption_listings',     'adoption_listings_age_years_nonneg',     'age_years >= 0'],
    ['donations',             'donations_amount_positive',              'amount > 0'],
    ['donations',             'donations_card_last4_format',            'card_last4 ~ ''^[0-9]{4}$'''],
    ['fundraising_campaigns', 'fundraising_campaigns_title_not_blank',  'char_length(btrim(title)) > 0'],
    ['fund_utilizations',     'fund_utilizations_description_not_blank','char_length(btrim(description)) > 0'],
    ['nutrition_logs',        'nutrition_logs_food_item_not_blank',     'char_length(btrim(food_item)) > 0'],
    ['nutrition_logs',        'nutrition_logs_quantity_grams_nonneg',   'quantity_grams >= 0'],
    ['nutrition_logs',        'nutrition_logs_calories_nonneg',         'calories >= 0'],
    ['nutrition_logs',        'nutrition_logs_protein_g_nonneg',        'protein_g >= 0'],
    ['nutrition_logs',        'nutrition_logs_fat_g_nonneg',            'fat_g >= 0'],
    ['nutrition_logs',        'nutrition_logs_carbs_g_nonneg',          'carbs_g >= 0']
  ]
  LOOP
    tbl := format('public.%I', spec[1])::regclass;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = tbl AND conname = spec[2]) THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%s) NOT VALID', tbl, spec[2], spec[3]);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = tbl AND conname = spec[2] AND NOT convalidated) THEN
      EXECUTE format('SELECT count(*) FROM %s WHERE NOT (%s)', tbl, spec[3]) INTO n;
      IF n = 0 THEN
        EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I', tbl, spec[2]);
      ELSE
        RAISE NOTICE 'Left % NOT VALID: % existing row(s) violate it', spec[2], n;
      END IF;
    END IF;
  END LOOP;
END $$;

-- =============================================
-- F. updated_at AUTO-MAINTENANCE
-- =============================================
-- The backend set updated_at by hand in only some places (vet profile upsert,
-- report notes); this keeps it correct on every UPDATE, whoever writes.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- One BEFORE UPDATE trigger per public table that has an updated_at column:
-- users, pets, medical_records, street_reports, appointments, vaccinations,
-- adoption_listings, adoption_requests, fundraising_campaigns, vet_profiles.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables tb
      ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'updated_at'
    ORDER BY c.table_name
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || t || '_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
      'trg_' || t || '_updated_at', t);
  END LOOP;
END $$;

-- =============================================
-- G. INDEXES
-- =============================================
-- Existing (kept): idx_predictions_pet, idx_reports_status, idx_nutrition_pet_date,
-- idx_medical_records_pet/_user, idx_report_updates_report, idx_reports_reporter,
-- idx_reports_assigned, uq_appointments_vet_slot, idx_appointments_owner/_vet,
-- idx_vaccinations_pet/_due, uq_adoption_requests_active, idx_adoption_listings_status,
-- idx_adoption_requests_listing/_requester, idx_donations_campaign/_donor,
-- idx_utilizations_campaign.

-- users: vet / NGO pickers filter by role (vetController, reportController, appointmentController).
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users(role);
-- Case-insensitive email uniqueness (no two accounts differing only by case).
-- users_email_key stays: it serves the exact-match lookups in authController.
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON public.users(lower(email));

-- pets: "my pets" = WHERE owner_id = ? ORDER BY created_at DESC. Replaces idx_pets_owner.
CREATE INDEX IF NOT EXISTS idx_pets_owner_created ON public.pets(owner_id, created_at DESC);
DROP INDEX IF EXISTS public.idx_pets_owner;

-- ai_predictions: history = WHERE user_id = ? ORDER BY created_at DESC (also covers
-- the ON DELETE CASCADE from users); admin dashboard counts/lists by prediction_type.
CREATE INDEX IF NOT EXISTS idx_predictions_user_created ON public.ai_predictions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_predictions_type_created ON public.ai_predictions(prediction_type, created_at DESC);

-- street_reports: report list is ORDER BY created_at DESC with optional filters.
CREATE INDEX IF NOT EXISTS idx_reports_created ON public.street_reports(created_at DESC);

-- report_updates.user_id: FK to users (ON DELETE SET NULL) had no index.
CREATE INDEX IF NOT EXISTS idx_report_updates_user ON public.report_updates(user_id);

-- appointments: filter by pet_id (list, consultation history, vet access check in utils/access.js).
CREATE INDEX IF NOT EXISTS idx_appointments_pet ON public.appointments(pet_id, appointment_date DESC);

-- vaccinations: FK columns to users (ON DELETE SET NULL) had no index.
CREATE INDEX IF NOT EXISTS idx_vaccinations_vet ON public.vaccinations(vet_id);
CREATE INDEX IF NOT EXISTS idx_vaccinations_added_by ON public.vaccinations(added_by);

-- adoption_listings: "my listings" = WHERE posted_by = ? ORDER BY created_at DESC; adopted_by FK.
CREATE INDEX IF NOT EXISTS idx_adoption_listings_poster ON public.adoption_listings(posted_by, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adoption_listings_adopted_by ON public.adoption_listings(adopted_by);

-- donations: admin list ORDER BY created_at DESC; recent completed donations
-- WHERE status = 'completed' ORDER BY completed_at DESC.
CREATE INDEX IF NOT EXISTS idx_donations_created ON public.donations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_donations_status_completed ON public.donations(status, completed_at DESC);

-- fundraising_campaigns: list WHERE status = ? ORDER BY created_at DESC; created_by FK.
CREATE INDEX IF NOT EXISTS idx_campaigns_status_created ON public.fundraising_campaigns(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_created_by ON public.fundraising_campaigns(created_by);

-- fund_utilizations.created_by FK.
CREATE INDEX IF NOT EXISTS idx_utilizations_created_by ON public.fund_utilizations(created_by);

-- vet_availability: idx_vet_availability_vet (vet_id, day_of_week) is a prefix of the
-- UNIQUE (vet_id, day_of_week, start_time) constraint's index, which already serves it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.vet_availability'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) LIKE 'UNIQUE (vet_id, day_of_week, start_time)%'
  ) THEN
    DROP INDEX IF EXISTS public.idx_vet_availability_vet;
  END IF;
END $$;

-- Drop exact duplicate indexes in public (same table, columns/expressions, opclasses,
-- order, collation, predicate). Never drops an index that backs a constraint (PK /
-- UNIQUE), never drops a unique index in favour of a non-unique one; among equals the
-- alphabetically first name is kept. Catches hand-made copies on the live DB.
DO $$
DECLARE
  dups TEXT[];
  dup  TEXT;
BEGIN
  -- Collect first, then drop, so the catalog isn't changing under the scan.
  SELECT array_agg(DISTINCT di.relname::text) INTO dups
    FROM pg_index d
    JOIN pg_class di    ON di.oid = d.indexrelid
    JOIN pg_class t     ON t.oid = d.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
    JOIN pg_index k
      ON k.indrelid = d.indrelid
     AND k.indexrelid <> d.indexrelid
     AND k.indnkeyatts = d.indnkeyatts
     AND k.indkey::text = d.indkey::text
     AND k.indclass::text = d.indclass::text
     AND k.indoption::text = d.indoption::text
     AND k.indcollation::text = d.indcollation::text
     AND COALESCE(pg_get_expr(k.indexprs, k.indrelid), '') = COALESCE(pg_get_expr(d.indexprs, d.indrelid), '')
     AND COALESCE(pg_get_expr(k.indpred,  k.indrelid), '') = COALESCE(pg_get_expr(d.indpred,  d.indrelid), '')
     AND k.indisunique >= d.indisunique
    JOIN pg_class ki    ON ki.oid = k.indexrelid
    WHERE NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = d.indexrelid)
      AND (
        EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = k.indexrelid)
        OR k.indisunique > d.indisunique
        OR ki.relname < di.relname
      );
  FOREACH dup IN ARRAY COALESCE(dups, '{}') LOOP
    RAISE NOTICE 'Dropping duplicate index %', dup;
    EXECUTE format('DROP INDEX IF EXISTS public.%I', dup);
  END LOOP;
END $$;

-- =============================================
-- H. handle_new_user() HARDENING
-- =============================================
-- Same role whitelist (user/vet/ngo; admin is never self-assigned). Added:
--   * SET search_path = public  (SECURITY DEFINER functions must pin it)
--   * ON CONFLICT (id) DO NOTHING (the auth middleware may have created the
--     profile first; a duplicate must not abort the sign-up)
--   * email stored lower-cased; blank names fall back to 'User'; name capped at 255.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _role TEXT;
BEGIN
  -- user_metadata is client-controlled, so only self-assignable roles are accepted.
  -- 'admin' is never accepted here: grant it manually.
  _role := COALESCE(NEW.raw_user_meta_data->>'role', 'user');
  IF _role NOT IN ('user', 'vet', 'ngo') THEN
    _role := 'user';
  END IF;

  INSERT INTO public.users (id, email, name, role, avatar_url)
  VALUES (
    NEW.id,
    lower(btrim(NEW.email)),
    LEFT(COALESCE(
      NULLIF(btrim(NEW.raw_user_meta_data->>'name'), ''),
      NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''),
      'User'), 255),
    _role,
    NEW.raw_user_meta_data->>'avatar_url'
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;
-- The trigger on auth.users (on_auth_user_created) already points at this function.

-- =============================================
-- I. RLS (re-asserted), GRANTS, POSTGREST RELOAD
-- =============================================
-- Backend-only access model: RLS on every table, NO policies. The backend uses
-- the service_role key, which bypasses RLS; anon/authenticated get nothing.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

COMMIT;

-- Refresh PostgREST's schema cache (dropped columns, pets.updated_at).
NOTIFY pgrst, 'reload schema';
