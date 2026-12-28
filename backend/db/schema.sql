-- =============================================
-- Animal Rescue & Care - Supabase schema (complete, current)
-- =============================================
-- This file is the whole schema for a FRESH Supabase project: run it once, on
-- its own, in the Supabase SQL editor. It equals the original schema plus
-- migrations 002, 003, 004 and 005 applied.
--
-- An EXISTING database must NOT be rebuilt from this file. Upgrade it by
-- running the files in db/migrations/ in order (002 → 003 → 004 → 005); they are kept
-- as the change history and are safe to re-run. See db/README.md.
--
-- Access model: the Express backend talks to the database with the
-- service_role key, which bypasses RLS. RLS is enabled on every table with NO
-- policies, so the public publishable key can read or write nothing directly.
-- =============================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

BEGIN;

-- =============================================
-- SHARED FUNCTIONS
-- =============================================
-- Keeps updated_at current on every UPDATE (one BEFORE UPDATE trigger per table).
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

-- =============================================
-- USERS (profile row for every auth.users account)
-- =============================================
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  role VARCHAR(50) NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'vet', 'ngo', 'admin')),
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_name_not_blank CHECK (char_length(btrim(name)) > 0),
  CONSTRAINT users_email_format CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+$')
);

-- Creates the public.users row when someone signs up through Supabase Auth.
-- ON CONFLICT (id) DO NOTHING: the auth middleware may have created it first.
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

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- =============================================
-- PETS
-- =============================================
CREATE TABLE IF NOT EXISTS public.pets (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  species VARCHAR(100),
  breed VARCHAR(255),
  age_years DECIMAL(4,1),
  weight_kg DECIMAL(6,2),
  gender VARCHAR(20),
  color VARCHAR(100),
  avatar_url TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pets_name_not_blank CHECK (char_length(btrim(name)) > 0),
  CONSTRAINT pets_age_years_nonneg CHECK (age_years >= 0),
  CONSTRAINT pets_weight_kg_nonneg CHECK (weight_kg >= 0)
);

-- =============================================
-- AI PREDICTIONS (emotion / eye disease / breed)
-- =============================================
CREATE TABLE IF NOT EXISTS public.ai_predictions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES public.pets(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  prediction_type VARCHAR(50) NOT NULL CHECK (prediction_type IN ('emotion', 'emotion_cat', 'emotion_dog', 'eye_disease', 'eye_disease_cat', 'eye_disease_dog', 'breed', 'breed_cat', 'breed_dog')),
  input_url TEXT,
  result JSONB,
  confidence DECIMAL(5,2),                -- percentage, 0–100
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ai_predictions_confidence_range CHECK (confidence BETWEEN 0 AND 100)
);

-- =============================================
-- MEDICAL RECORDS (OCR)
-- =============================================
-- user_id = uploader. ON DELETE CASCADE: a deleted account takes its uploads with it.
CREATE TABLE IF NOT EXISTS public.medical_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES public.pets(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  record_type VARCHAR(100),
  document_url TEXT,
  extracted_text TEXT,
  structured_data JSONB,
  vet_name VARCHAR(255),
  visit_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  summary TEXT,                           -- short human-readable summary
  file_type VARCHAR(100),                 -- mime type of the uploaded document
  ocr_status VARCHAR(20) NOT NULL DEFAULT 'completed'
    CHECK (ocr_status IN ('completed', 'failed', 'manual')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================
-- STREET ANIMAL REPORTS
-- =============================================
-- reporter_id / assigned_to are SET NULL on account deletion: the rescue case is kept.
CREATE TABLE IF NOT EXISTS public.street_reports (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  reporter_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  report_number VARCHAR(50) NOT NULL UNIQUE DEFAULT ('RPT-' || UPPER(SUBSTRING(uuid_generate_v4()::text, 1, 8))),
  species VARCHAR(100),
  description TEXT,
  image_url TEXT,
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  address TEXT,
  status VARCHAR(50) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'resolved', 'closed')),
  assigned_to UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  urgency VARCHAR(20) NOT NULL DEFAULT 'medium'
    CHECK (urgency IN ('low', 'medium', 'high', 'critical')),
  animal_condition TEXT,
  -- ISO country of the report (migration 006). NULL = unknown, visible to every NGO.
  country_code CHAR(2),
  CONSTRAINT street_reports_latitude_range CHECK (latitude BETWEEN -90 AND 90),
  CONSTRAINT street_reports_longitude_range CHECK (longitude BETWEEN -180 AND 180),
  CONSTRAINT street_reports_coords_pair CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CONSTRAINT street_reports_country_code_format CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$')
);

-- Status history / rescue coordination log (one row per status change or note)
CREATE TABLE IF NOT EXISTS public.report_updates (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  report_id UUID NOT NULL REFERENCES public.street_reports(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  status VARCHAR(50) CHECK (status IN ('pending', 'in_progress', 'resolved', 'closed')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================
-- VETERINARY APPOINTMENTS
-- =============================================
-- Public vet profile (one per vet user)
CREATE TABLE IF NOT EXISTS public.vet_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  specialization VARCHAR(255),
  clinic_name VARCHAR(255),
  clinic_address TEXT,
  phone VARCHAR(50),
  bio TEXT,
  experience_years INT CHECK (experience_years >= 0),
  consultation_fee DECIMAL(10,2) CHECK (consultation_fee >= 0),
  -- IANA zone of the weekly hours (migration 006). NULL = Asia/Karachi.
  time_zone VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT vet_profiles_time_zone_format CHECK (time_zone IS NULL OR time_zone ~ '^[A-Za-z][A-Za-z0-9_+/-]{1,63}$')
);

-- Weekly availability: day_of_week 0 = Sunday … 6 = Saturday, times in the vet's
-- time zone (vet_profiles.time_zone, Asia/Karachi when NULL)
CREATE TABLE IF NOT EXISTS public.vet_availability (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  vet_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  slot_minutes INT NOT NULL DEFAULT 30 CHECK (slot_minutes BETWEEN 10 AND 240),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_time > start_time),
  UNIQUE (vet_id, day_of_week, start_time)
);

-- owner_id CASCADE (the owner's bookings); vet_id SET NULL keeps the pet's
-- consultation history if the vet's account is deleted.
CREATE TABLE IF NOT EXISTS public.appointments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID NOT NULL REFERENCES public.pets(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  vet_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  appointment_date TIMESTAMPTZ NOT NULL,
  duration_minutes INT NOT NULL DEFAULT 30,
  reason TEXT,
  status VARCHAR(50) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'completed')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  diagnosis TEXT,
  prescription TEXT,
  follow_up_date DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Who cancelled (owner, vet or admin) and when; NULL when not cancelled or not recorded.
  cancelled_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  cancelled_at TIMESTAMPTZ,
  CONSTRAINT appointments_duration_positive CHECK (duration_minutes > 0)
);

-- =============================================
-- VACCINATIONS
-- =============================================
CREATE TABLE IF NOT EXISTS public.vaccinations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID NOT NULL REFERENCES public.pets(id) ON DELETE CASCADE,
  vaccine_name VARCHAR(255) NOT NULL,
  administered_date DATE NOT NULL,
  next_due_date DATE,
  vet_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  batch_number VARCHAR(255),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dose_number INT CHECK (dose_number IS NULL OR dose_number BETWEEN 1 AND 10),
  clinic_name VARCHAR(255),
  certificate_url TEXT,                   -- photo of the vaccination card / certificate
  added_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT vaccinations_vaccine_name_not_blank CHECK (char_length(btrim(vaccine_name)) > 0),
  CONSTRAINT vaccinations_due_after_administered
    CHECK (next_due_date IS NULL OR administered_date IS NULL OR next_due_date > administered_date)
);

-- =============================================
-- ADOPTION
-- =============================================
CREATE TABLE IF NOT EXISTS public.adoption_listings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  posted_by UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  pet_name VARCHAR(255) NOT NULL,
  species VARCHAR(100),
  breed VARCHAR(255),
  age_years DECIMAL(4,1),
  gender VARCHAR(20),
  description TEXT,
  images TEXT[],
  is_vaccinated BOOLEAN NOT NULL DEFAULT FALSE,
  is_neutered BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(50) NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'adopted', 'pending')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  color VARCHAR(100),
  size VARCHAR(20) CHECK (size IS NULL OR size IN ('small', 'medium', 'large')),
  health_notes TEXT,
  location VARCHAR(255),
  contact_phone VARCHAR(50),
  adopted_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT adoption_listings_pet_name_not_blank CHECK (char_length(btrim(pet_name)) > 0),
  CONSTRAINT adoption_listings_age_years_nonneg CHECK (age_years >= 0)
);

CREATE TABLE IF NOT EXISTS public.adoption_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  listing_id UUID NOT NULL REFERENCES public.adoption_listings(id) ON DELETE CASCADE,
  requester_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  message TEXT,
  status VARCHAR(50) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  phone VARCHAR(50),
  address TEXT,
  home_type VARCHAR(20) CHECK (home_type IS NULL OR home_type IN ('house', 'apartment', 'farm', 'other')),
  has_other_pets BOOLEAN NOT NULL DEFAULT FALSE,
  has_children BOOLEAN NOT NULL DEFAULT FALSE,
  experience TEXT,
  decision_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT adoption_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn'))
);

-- =============================================
-- DONATIONS & FUNDRAISING
-- =============================================
CREATE TABLE IF NOT EXISTS public.fundraising_campaigns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  title VARCHAR(255) NOT NULL,
  description TEXT,
  category VARCHAR(50) NOT NULL DEFAULT 'general'
    CHECK (category IN ('general', 'medical', 'food', 'shelter', 'rescue', 'vaccination')),
  goal_amount DECIMAL(12,2) NOT NULL CHECK (goal_amount > 0),
  image_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'closed')),
  ends_at DATE,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- When the completed donations first reached goal_amount (set once by the backend).
  goal_reached_at TIMESTAMPTZ,
  CONSTRAINT fundraising_campaigns_title_not_blank CHECK (char_length(btrim(title)) > 0)
);

-- How raised money was spent (fund utilization / transparency)
CREATE TABLE IF NOT EXISTS public.fund_utilizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id UUID NOT NULL REFERENCES public.fundraising_campaigns(id) ON DELETE CASCADE,
  amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  description TEXT NOT NULL,
  spent_on DATE NOT NULL DEFAULT CURRENT_DATE,
  receipt_url TEXT,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fund_utilizations_description_not_blank CHECK (char_length(btrim(description)) > 0)
);

-- donor_id SET NULL: financial records survive account deletion (shown as anonymous).
CREATE TABLE IF NOT EXISTS public.donations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  donor_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  amount DECIMAL(10,2) NOT NULL,
  currency VARCHAR(10) NOT NULL DEFAULT 'PKR',
  payment_method VARCHAR(100),
  transaction_id VARCHAR(255),
  status VARCHAR(50) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'refunded')),
  message TEXT,
  is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  campaign_id UUID REFERENCES public.fundraising_campaigns(id) ON DELETE SET NULL,  -- NULL = general fund
  receipt_number VARCHAR(30) UNIQUE,
  card_last4 VARCHAR(4),                  -- only the last 4 digits are ever stored
  failure_reason TEXT,
  completed_at TIMESTAMPTZ,
  CONSTRAINT donations_amount_positive CHECK (amount > 0),
  CONSTRAINT donations_card_last4_format CHECK (card_last4 ~ '^[0-9]{4}$')
);

-- =============================================
-- NUTRITION LOGS
-- =============================================
CREATE TABLE IF NOT EXISTS public.nutrition_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID NOT NULL REFERENCES public.pets(id) ON DELETE CASCADE,
  log_date DATE NOT NULL DEFAULT CURRENT_DATE,
  food_item VARCHAR(255) NOT NULL,
  quantity_grams DECIMAL(8,2),
  calories DECIMAL(8,2),
  protein_g DECIMAL(6,2),
  fat_g DECIMAL(6,2),
  carbs_g DECIMAL(6,2),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT nutrition_logs_food_item_not_blank CHECK (char_length(btrim(food_item)) > 0),
  CONSTRAINT nutrition_logs_quantity_grams_nonneg CHECK (quantity_grams >= 0),
  CONSTRAINT nutrition_logs_calories_nonneg CHECK (calories >= 0),
  CONSTRAINT nutrition_logs_protein_g_nonneg CHECK (protein_g >= 0),
  CONSTRAINT nutrition_logs_fat_g_nonneg CHECK (fat_g >= 0),
  CONSTRAINT nutrition_logs_carbs_g_nonneg CHECK (carbs_g >= 0)
);

-- =============================================
-- NOTIFICATION READ STATE (in-app inbox, one row per user)
-- =============================================
-- read_ids: opaque inbox item ids, newest first (the backend keeps 500);
-- last_seen_at: items at or before it count as read.
CREATE TABLE IF NOT EXISTS public.notification_reads (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  last_seen_at TIMESTAMPTZ,
  read_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT notification_reads_read_ids_array CHECK (
    CASE WHEN jsonb_typeof(read_ids) = 'array' THEN jsonb_array_length(read_ids) <= 1000 ELSE FALSE END
  )
);

-- =============================================
-- updated_at TRIGGERS
-- =============================================
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'pets', 'medical_records', 'street_reports', 'appointments', 'vaccinations',
    'adoption_listings', 'adoption_requests', 'fundraising_campaigns', 'vet_profiles',
    'notification_reads'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || t || '_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
      'trg_' || t || '_updated_at', t);
  END LOOP;
END $$;

-- =============================================
-- INDEXES (PK / UNIQUE constraints create their own)
-- =============================================
-- users
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users(role);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON public.users(lower(email));   -- case-insensitive uniqueness

-- pets
CREATE INDEX IF NOT EXISTS idx_pets_owner_created ON public.pets(owner_id, created_at DESC);

-- ai_predictions
CREATE INDEX IF NOT EXISTS idx_predictions_pet ON public.ai_predictions(pet_id);
CREATE INDEX IF NOT EXISTS idx_predictions_user_created ON public.ai_predictions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_predictions_type_created ON public.ai_predictions(prediction_type, created_at DESC);

-- medical_records
CREATE INDEX IF NOT EXISTS idx_medical_records_pet ON public.medical_records(pet_id, visit_date DESC);
CREATE INDEX IF NOT EXISTS idx_medical_records_user ON public.medical_records(user_id, created_at DESC);

-- street_reports / report_updates
CREATE INDEX IF NOT EXISTS idx_reports_status ON public.street_reports(status);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON public.street_reports(reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_assigned ON public.street_reports(assigned_to);
CREATE INDEX IF NOT EXISTS idx_reports_created ON public.street_reports(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_street_reports_country_created ON public.street_reports (country_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_updates_report ON public.report_updates(report_id, created_at);
CREATE INDEX IF NOT EXISTS idx_report_updates_user ON public.report_updates(user_id);

-- appointments (no double booking: one active appointment per vet per start time)
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_vet_slot
  ON public.appointments(vet_id, appointment_date)
  WHERE status IN ('pending', 'confirmed');
CREATE INDEX IF NOT EXISTS idx_appointments_owner ON public.appointments(owner_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_vet ON public.appointments(vet_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_pet ON public.appointments(pet_id, appointment_date DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_cancelled_by
  ON public.appointments(cancelled_by) WHERE cancelled_by IS NOT NULL;

-- vaccinations
CREATE INDEX IF NOT EXISTS idx_vaccinations_pet ON public.vaccinations(pet_id, administered_date DESC);
CREATE INDEX IF NOT EXISTS idx_vaccinations_due ON public.vaccinations(next_due_date);
CREATE INDEX IF NOT EXISTS idx_vaccinations_vet ON public.vaccinations(vet_id);
CREATE INDEX IF NOT EXISTS idx_vaccinations_added_by ON public.vaccinations(added_by);

-- adoption (one active application per person per listing)
CREATE UNIQUE INDEX IF NOT EXISTS uq_adoption_requests_active
  ON public.adoption_requests(listing_id, requester_id)
  WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_adoption_listings_status ON public.adoption_listings(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adoption_listings_poster ON public.adoption_listings(posted_by, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adoption_listings_adopted_by ON public.adoption_listings(adopted_by);
CREATE INDEX IF NOT EXISTS idx_adoption_requests_listing ON public.adoption_requests(listing_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adoption_requests_requester ON public.adoption_requests(requester_id, created_at DESC);

-- donations / fundraising
CREATE INDEX IF NOT EXISTS idx_donations_campaign ON public.donations(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_donations_donor ON public.donations(donor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_donations_created ON public.donations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_donations_status_completed ON public.donations(status, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_status_created ON public.fundraising_campaigns(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_created_by ON public.fundraising_campaigns(created_by);
CREATE INDEX IF NOT EXISTS idx_utilizations_campaign ON public.fund_utilizations(campaign_id, spent_on DESC);
CREATE INDEX IF NOT EXISTS idx_utilizations_created_by ON public.fund_utilizations(created_by);

-- nutrition_logs
CREATE INDEX IF NOT EXISTS idx_nutrition_pet_date ON public.nutrition_logs(pet_id, log_date);

-- =============================================
-- ROW LEVEL SECURITY - enabled everywhere, no policies (backend-only access)
-- =============================================
ALTER TABLE public.users                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pets                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_predictions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.medical_records       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.street_reports        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_updates        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vet_profiles          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vet_availability      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vaccinations          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adoption_listings     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adoption_requests     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fundraising_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fund_utilizations     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donations             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nutrition_logs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_reads    ENABLE ROW LEVEL SECURITY;

-- =============================================
-- GRANTS - the backend connects as service_role
-- =============================================
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

COMMIT;

-- Refresh PostgREST's schema cache so the API sees everything immediately.
NOTIFY pgrst, 'reload schema';
