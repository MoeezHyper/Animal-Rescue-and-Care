-- =============================================
-- Animal Rescue & Care — Supabase Schema
-- =============================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =============================================
-- USERS
-- =============================================
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  role VARCHAR(50) DEFAULT 'user' CHECK (role IN ('user', 'vet', 'ngo', 'admin')),
  avatar_url TEXT,
  google_id VARCHAR(255),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- AUTH TRIGGERS
-- =============================================
CREATE OR REPLACE FUNCTION public.handle_new_user() 
RETURNS TRIGGER AS $$
DECLARE
  _role TEXT;
BEGIN
  -- Extract role from user_metadata, validate against self-assignable values, default to 'user'.
  -- 'admin' is never accepted here: user_metadata is client-controlled. Grant admin manually.
  _role := COALESCE(new.raw_user_meta_data->>'role', 'user');
  IF _role NOT IN ('user', 'vet', 'ngo') THEN
    _role := 'user';
  END IF;

  INSERT INTO public.users (id, email, name, role, avatar_url)
  VALUES (
    new.id, 
    new.email, 
    COALESCE(new.raw_user_meta_data->>'name', new.raw_user_meta_data->>'full_name', 'User'),
    _role,
    new.raw_user_meta_data->>'avatar_url'
  );
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();


-- =============================================
-- PETS
-- =============================================
CREATE TABLE IF NOT EXISTS pets (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id UUID REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  species VARCHAR(100),
  breed VARCHAR(255),
  age_years DECIMAL(4,1),
  weight_kg DECIMAL(6,2),
  gender VARCHAR(20),
  color VARCHAR(100),
  avatar_url TEXT,
  microchip_id VARCHAR(255),
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- AI PREDICTIONS
-- =============================================
CREATE TABLE IF NOT EXISTS ai_predictions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES pets(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id),
  prediction_type VARCHAR(50) NOT NULL CHECK (prediction_type IN ('emotion', 'emotion_cat', 'emotion_dog', 'eye_disease', 'eye_disease_cat', 'eye_disease_dog', 'breed', 'breed_cat', 'breed_dog')),
  input_url TEXT,
  result JSONB,
  confidence DECIMAL(5,2),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- MEDICAL RECORDS (OCR)
-- =============================================
CREATE TABLE IF NOT EXISTS medical_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES pets(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id),
  record_type VARCHAR(100),
  document_url TEXT,
  extracted_text TEXT,
  structured_data JSONB,
  vet_name VARCHAR(255),
  visit_date DATE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- STREET ANIMAL REPORTS
-- =============================================
CREATE TABLE IF NOT EXISTS street_reports (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  reporter_id UUID REFERENCES users(id),
  report_number VARCHAR(50) UNIQUE DEFAULT ('RPT-' || UPPER(SUBSTRING(uuid_generate_v4()::text, 1, 8))),
  species VARCHAR(100),
  description TEXT,
  image_url TEXT,
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  address TEXT,
  status VARCHAR(50) DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'resolved', 'closed')),
  assigned_to UUID REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- VETERINARY APPOINTMENTS
-- =============================================
CREATE TABLE IF NOT EXISTS appointments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES pets(id) ON DELETE CASCADE,
  owner_id UUID REFERENCES users(id),
  vet_id UUID REFERENCES users(id),
  appointment_date TIMESTAMPTZ NOT NULL,
  duration_minutes INT DEFAULT 30,
  reason TEXT,
  status VARCHAR(50) DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'completed')),
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- VACCINATIONS
-- =============================================
CREATE TABLE IF NOT EXISTS vaccinations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES pets(id) ON DELETE CASCADE,
  vaccine_name VARCHAR(255) NOT NULL,
  administered_date DATE,
  next_due_date DATE,
  vet_id UUID REFERENCES users(id),
  batch_number VARCHAR(255),
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- ADOPTIONS
-- =============================================
CREATE TABLE IF NOT EXISTS adoption_listings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  posted_by UUID REFERENCES users(id),
  pet_name VARCHAR(255) NOT NULL,
  species VARCHAR(100),
  breed VARCHAR(255),
  age_years DECIMAL(4,1),
  gender VARCHAR(20),
  description TEXT,
  images TEXT[],
  is_vaccinated BOOLEAN DEFAULT FALSE,
  is_neutered BOOLEAN DEFAULT FALSE,
  status VARCHAR(50) DEFAULT 'available' CHECK (status IN ('available', 'adopted', 'pending')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS adoption_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  listing_id UUID REFERENCES adoption_listings(id) ON DELETE CASCADE,
  requester_id UUID REFERENCES users(id),
  message TEXT,
  status VARCHAR(50) DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- DONATIONS
-- =============================================
CREATE TABLE IF NOT EXISTS donations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  donor_id UUID REFERENCES users(id),
  amount DECIMAL(10,2) NOT NULL,
  currency VARCHAR(10) DEFAULT 'USD',
  purpose VARCHAR(255),
  payment_method VARCHAR(100),
  transaction_id VARCHAR(255),
  status VARCHAR(50) DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'refunded')),
  message TEXT,
  is_anonymous BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- NUTRITION LOGS
-- =============================================
CREATE TABLE IF NOT EXISTS nutrition_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  pet_id UUID REFERENCES pets(id) ON DELETE CASCADE,
  log_date DATE DEFAULT CURRENT_DATE,
  food_item VARCHAR(255) NOT NULL,
  quantity_grams DECIMAL(8,2),
  calories DECIMAL(8,2),
  protein_g DECIMAL(6,2),
  fat_g DECIMAL(6,2),
  carbs_g DECIMAL(6,2),
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================
-- INDEXES
-- =============================================
CREATE INDEX IF NOT EXISTS idx_pets_owner ON pets(owner_id);
CREATE INDEX IF NOT EXISTS idx_predictions_pet ON ai_predictions(pet_id);
CREATE INDEX IF NOT EXISTS idx_reports_status ON street_reports(status);
CREATE INDEX IF NOT EXISTS idx_nutrition_pet_date ON nutrition_logs(pet_id, log_date);

-- =============================================
-- ROW LEVEL SECURITY (RLS) - PRODUCTION READY
-- =============================================
-- Since your app communicates with the database entirely through your Node.js backend 
-- (which uses the SUPABASE_SERVICE_KEY that bypasses RLS), the absolute most secure 
-- configuration is to enable RLS on all tables and create NO policies. 
-- This completely blocks anyone who extracts your public 'anon' key from querying your database directly!

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE pets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE medical_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE street_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE vaccinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE adoption_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE adoption_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE donations ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_logs ENABLE ROW LEVEL SECURITY;

