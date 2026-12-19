-- =============================================
-- Migration 006 - Region: the vet's time zone and the country of a street report
--   A. vet_profiles.time_zone      (IANA zone of the vet's weekly hours, e.g. 'Europe/London')
--   B. street_reports.country_code (ISO country of the report, e.g. 'PK'; NGOs see their own country)
--   C. PostgREST reload
--
-- Safe to run more than once: every step checks the catalog first.
-- Runs in one transaction: if any statement fails, nothing is applied.
-- The backend works with or without this migration: it probes for the new
-- columns and, while they are missing, keeps the old behaviour (every vet's
-- hours are Pakistan time, every NGO sees every report).
-- Both columns are nullable and there is no backfill:
--   time_zone NULL    = Asia/Karachi (every existing vet keeps today's hours)
--   country_code NULL = unknown country (every existing report stays visible to every NGO)
-- No new tables and no RLS change (the backend uses the service_role key).
-- Prerequisites: 002 to 005 already applied (or a database built from schema.sql).
-- =============================================

BEGIN;

-- =============================================
-- A. VET PROFILES: TIME ZONE
-- =============================================
-- Saved from the vet's phone the first time they save their profile or hours,
-- and editable on the hours screen.
ALTER TABLE public.vet_profiles ADD COLUMN IF NOT EXISTS time_zone VARCHAR(64);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.vet_profiles'::regclass
                   AND conname = 'vet_profiles_time_zone_format') THEN
    ALTER TABLE public.vet_profiles
      ADD CONSTRAINT vet_profiles_time_zone_format
      CHECK (time_zone IS NULL OR time_zone ~ '^[A-Za-z][A-Za-z0-9_+/-]{1,63}$');
  END IF;
END $$;

-- =============================================
-- B. STREET REPORTS: COUNTRY
-- =============================================
-- The report location's country (from the phone's reverse geocode), else the
-- reporter's Region setting, else NULL.
ALTER TABLE public.street_reports ADD COLUMN IF NOT EXISTS country_code CHAR(2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.street_reports'::regclass
                   AND conname = 'street_reports_country_code_format') THEN
    ALTER TABLE public.street_reports
      ADD CONSTRAINT street_reports_country_code_format
      CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$');
  END IF;
END $$;

-- NGO feeds: "reports in my country (or with no country), newest first".
CREATE INDEX IF NOT EXISTS idx_street_reports_country_created
  ON public.street_reports (country_code, created_at DESC);

-- =============================================
-- C. POSTGREST RELOAD
-- =============================================
-- Refresh PostgREST's schema cache (new columns). Inside the transaction, so it
-- is only sent if everything above commits.
NOTIFY pgrst, 'reload schema';

COMMIT;
