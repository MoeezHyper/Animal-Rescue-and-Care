-- =============================================
-- Migration 003 — Modules 10–12
--   10. Pet Vaccination Management
--   11. Pet Adoption Platform
--   12. Donation and Fundraising Management
-- Safe to run more than once.
-- =============================================

-- =============================================
-- 10. VACCINATIONS
-- =============================================
ALTER TABLE vaccinations
  ADD COLUMN IF NOT EXISTS dose_number INT CHECK (dose_number IS NULL OR dose_number BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS clinic_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS certificate_url TEXT,          -- photo of the vaccination card / certificate
  ADD COLUMN IF NOT EXISTS added_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_vaccinations_pet ON vaccinations(pet_id, administered_date DESC);
CREATE INDEX IF NOT EXISTS idx_vaccinations_due ON vaccinations(next_due_date);

-- =============================================
-- 11. ADOPTION
-- =============================================
ALTER TABLE adoption_listings
  ADD COLUMN IF NOT EXISTS color VARCHAR(100),
  ADD COLUMN IF NOT EXISTS size VARCHAR(20) CHECK (size IS NULL OR size IN ('small', 'medium', 'large')),
  ADD COLUMN IF NOT EXISTS health_notes TEXT,
  ADD COLUMN IF NOT EXISTS location VARCHAR(255),
  ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(50),
  ADD COLUMN IF NOT EXISTS adopted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE adoption_requests
  ADD COLUMN IF NOT EXISTS phone VARCHAR(50),
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS home_type VARCHAR(20) CHECK (home_type IS NULL OR home_type IN ('house', 'apartment', 'farm', 'other')),
  ADD COLUMN IF NOT EXISTS has_other_pets BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS has_children BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS experience TEXT,
  ADD COLUMN IF NOT EXISTS decision_note TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- Allow applicants to withdraw: replace the status check constraint.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.adoption_requests'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.adoption_requests DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE adoption_requests
  ADD CONSTRAINT adoption_requests_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn'));

-- One active application per person per listing.
CREATE UNIQUE INDEX IF NOT EXISTS uq_adoption_requests_active
  ON adoption_requests(listing_id, requester_id)
  WHERE status IN ('pending', 'approved');

CREATE INDEX IF NOT EXISTS idx_adoption_listings_status ON adoption_listings(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adoption_requests_listing ON adoption_requests(listing_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adoption_requests_requester ON adoption_requests(requester_id, created_at DESC);

-- =============================================
-- 12. DONATIONS & FUNDRAISING
-- =============================================
CREATE TABLE IF NOT EXISTS fundraising_campaigns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  title VARCHAR(255) NOT NULL,
  description TEXT,
  category VARCHAR(50) DEFAULT 'general'
    CHECK (category IN ('general', 'medical', 'food', 'shelter', 'rescue', 'vaccination')),
  goal_amount DECIMAL(12,2) NOT NULL CHECK (goal_amount > 0),
  image_url TEXT,
  status VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active', 'completed', 'closed')),
  ends_at DATE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- How raised money was spent (fund utilization / transparency)
CREATE TABLE IF NOT EXISTS fund_utilizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id UUID NOT NULL REFERENCES fundraising_campaigns(id) ON DELETE CASCADE,
  amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  description TEXT NOT NULL,
  spent_on DATE DEFAULT CURRENT_DATE,
  receipt_url TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE donations
  ADD COLUMN IF NOT EXISTS campaign_id UUID REFERENCES fundraising_campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS receipt_number VARCHAR(30) UNIQUE,
  ADD COLUMN IF NOT EXISTS card_last4 VARCHAR(4),        -- only the last 4 digits are ever stored
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_donations_campaign ON donations(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_donations_donor ON donations(donor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_utilizations_campaign ON fund_utilizations(campaign_id, spent_on DESC);

-- =============================================
-- Security: backend-only access (RLS on, no policies)
-- =============================================
ALTER TABLE fundraising_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE fund_utilizations ENABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE
  public.vaccinations, public.adoption_listings, public.adoption_requests,
  public.donations, public.fundraising_campaigns, public.fund_utilizations
TO service_role;

NOTIFY pgrst, 'reload schema';
