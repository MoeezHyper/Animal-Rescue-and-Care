-- =============================================
-- Migration 002 — Modules 7–9
--   7. Automated Medical Records (OCR)
--   8. Street Animal Reporting
--   9. Veterinary Appointment System
-- Safe to run more than once.
-- =============================================

-- ── Fix: backend (service_role) lost access to these tables ─────────────────
GRANT ALL ON TABLE
  public.medical_records,
  public.street_reports,
  public.appointments,
  public.vaccinations,
  public.adoption_listings,
  public.adoption_requests,
  public.donations
TO service_role;

-- =============================================
-- 7. MEDICAL RECORDS (OCR)
-- =============================================
ALTER TABLE medical_records
  ADD COLUMN IF NOT EXISTS summary TEXT,                 -- short human-readable summary
  ADD COLUMN IF NOT EXISTS file_type VARCHAR(100),       -- mime type of the uploaded document
  ADD COLUMN IF NOT EXISTS ocr_status VARCHAR(20) DEFAULT 'completed'
    CHECK (ocr_status IN ('completed', 'failed', 'manual')),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_medical_records_pet ON medical_records(pet_id, visit_date DESC);
CREATE INDEX IF NOT EXISTS idx_medical_records_user ON medical_records(user_id, created_at DESC);

-- =============================================
-- 8. STREET ANIMAL REPORTS
-- =============================================
ALTER TABLE street_reports
  ADD COLUMN IF NOT EXISTS urgency VARCHAR(20) DEFAULT 'medium'
    CHECK (urgency IN ('low', 'medium', 'high', 'critical')),
  ADD COLUMN IF NOT EXISTS animal_condition TEXT;

-- Status history / rescue coordination log (one row per status change or note)
CREATE TABLE IF NOT EXISTS report_updates (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  report_id UUID NOT NULL REFERENCES street_reports(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status VARCHAR(50) CHECK (status IN ('pending', 'in_progress', 'resolved', 'closed')),
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_updates_report ON report_updates(report_id, created_at);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON street_reports(reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_assigned ON street_reports(assigned_to);

-- =============================================
-- 9. VETERINARY APPOINTMENTS
-- =============================================
-- Public vet profile (one per vet user)
CREATE TABLE IF NOT EXISTS vet_profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  specialization VARCHAR(255),
  clinic_name VARCHAR(255),
  clinic_address TEXT,
  phone VARCHAR(50),
  bio TEXT,
  experience_years INT CHECK (experience_years >= 0),
  consultation_fee DECIMAL(10,2) CHECK (consultation_fee >= 0),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Weekly availability: day_of_week 0 = Sunday … 6 = Saturday, times in clinic local time
CREATE TABLE IF NOT EXISTS vet_availability (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  vet_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  slot_minutes INT NOT NULL DEFAULT 30 CHECK (slot_minutes BETWEEN 10 AND 240),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CHECK (end_time > start_time),
  UNIQUE (vet_id, day_of_week, start_time)
);

CREATE INDEX IF NOT EXISTS idx_vet_availability_vet ON vet_availability(vet_id, day_of_week);

-- Consultation details recorded by the vet
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS diagnosis TEXT,
  ADD COLUMN IF NOT EXISTS prescription TEXT,
  ADD COLUMN IF NOT EXISTS follow_up_date DATE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- No double booking: one active appointment per vet per start time
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_vet_slot
  ON appointments(vet_id, appointment_date)
  WHERE status IN ('pending', 'confirmed');

CREATE INDEX IF NOT EXISTS idx_appointments_owner ON appointments(owner_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_vet ON appointments(vet_id, appointment_date);

-- =============================================
-- Security: backend-only access (RLS on, no policies)
-- =============================================
ALTER TABLE report_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE vet_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE vet_availability ENABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.report_updates, public.vet_profiles, public.vet_availability TO service_role;

-- Refresh PostgREST's schema cache so the API sees the new tables/columns now
NOTIFY pgrst, 'reload schema';
