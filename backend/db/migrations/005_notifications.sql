-- =============================================
-- Migration 005 - Notifications inbox: who cancelled, goal reached, read state
--   A. appointments.cancelled_by / cancelled_at  (who cancelled a booking, and when)
--   B. fundraising_campaigns.goal_reached_at     (+ backfill from completed donations)
--   C. notification_reads                         (per-user inbox read state, synced across devices)
--   D. RLS, grants, PostgREST reload
--
-- Safe to run more than once: every step checks the catalog first.
-- Runs in one transaction: if any statement fails, nothing is applied.
-- The backend works with or without this migration: it probes for the new
-- columns and table and, while they are missing, keeps the old behaviour
-- (neutral "was cancelled" wording, no goal-reached items, read state kept on
-- the phone only).
-- Prerequisites: 002, 003 and 004 already applied (or a database built from schema.sql).
-- =============================================

BEGIN;

-- Same function as 004 (re-created so this file does not depend on its exact state).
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
-- A. APPOINTMENTS: WHO CANCELLED, AND WHEN
-- =============================================
-- Set by the backend on every cancel path (owner, assigned vet, admin).
-- cancelled_by is SET NULL when that account is deleted: the booking stays and
-- the inbox falls back to neutral wording. Rows cancelled before this
-- migration keep NULL (the actor was never recorded).
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS cancelled_by UUID;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

-- FK cancelled_by → users ON DELETE SET NULL. Same catalog check as 004: an
-- existing FK on the column is kept when it is already right, otherwise
-- replaced (names are never assumed).
DO $$
DECLARE
  r     RECORD;
  attn  SMALLINT;
  keep  BOOLEAN := FALSE;
BEGIN
  SELECT attnum INTO attn FROM pg_attribute
    WHERE attrelid = 'public.appointments'::regclass AND attname = 'cancelled_by' AND NOT attisdropped;
  IF attn IS NULL THEN
    RAISE EXCEPTION 'Column appointments.cancelled_by not found';
  END IF;

  FOR r IN
    SELECT conname, confrelid, confdeltype FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass AND contype = 'f' AND conkey = ARRAY[attn]
    ORDER BY conname
  LOOP
    IF NOT keep AND r.confrelid = 'public.users'::regclass AND r.confdeltype = 'n' THEN
      keep := TRUE;
    ELSE
      EXECUTE format('ALTER TABLE public.appointments DROP CONSTRAINT %I', r.conname);
    END IF;
  END LOOP;

  IF NOT keep THEN
    -- A leftover constraint with the target name on another column would clash.
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conrelid = 'public.appointments'::regclass AND conname = 'appointments_cancelled_by_fkey') THEN
      ALTER TABLE public.appointments DROP CONSTRAINT appointments_cancelled_by_fkey;
    END IF;
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_cancelled_by_fkey
      FOREIGN KEY (cancelled_by) REFERENCES public.users(id) ON DELETE SET NULL;
  END IF;
END $$;

-- FK column index (the ON DELETE SET NULL lookup); most rows are NULL.
CREATE INDEX IF NOT EXISTS idx_appointments_cancelled_by
  ON public.appointments(cancelled_by) WHERE cancelled_by IS NOT NULL;

-- =============================================
-- B. CAMPAIGNS: WHEN THE GOAL WAS REACHED
-- =============================================
-- Set once by the backend (conditional UPDATE ... WHERE goal_reached_at IS NULL)
-- when a completed donation takes the campaign's completed total to the goal.
ALTER TABLE public.fundraising_campaigns ADD COLUMN IF NOT EXISTS goal_reached_at TIMESTAMPTZ;

-- Backfill: the completion time of the donation whose running total (completed
-- donations in completion order) first reached goal_amount. Only rows that are
-- still NULL, so re-running changes nothing. The updated_at trigger is paused
-- for the backfill so campaigns don't all look "edited just now"; the
-- transaction restores it even if the UPDATE fails.
DO $$
DECLARE
  has_trg BOOLEAN;
  n       INTEGER;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.fundraising_campaigns'::regclass
      AND tgname = 'trg_fundraising_campaigns_updated_at'
      AND NOT tgisinternal
  ) INTO has_trg;
  IF has_trg THEN
    ALTER TABLE public.fundraising_campaigns DISABLE TRIGGER trg_fundraising_campaigns_updated_at;
  END IF;

  WITH running AS (
    SELECT d.campaign_id,
           COALESCE(d.completed_at, d.created_at) AS done_at,
           SUM(d.amount) OVER (
             PARTITION BY d.campaign_id
             ORDER BY COALESCE(d.completed_at, d.created_at), d.id
             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
           ) AS total
    FROM public.donations d
    WHERE d.status = 'completed' AND d.campaign_id IS NOT NULL
  ),
  reached AS (
    SELECT r.campaign_id, MIN(r.done_at) AS reached_at
    FROM running r
    JOIN public.fundraising_campaigns c ON c.id = r.campaign_id
    WHERE c.goal_reached_at IS NULL AND r.total >= c.goal_amount
    GROUP BY r.campaign_id
  )
  UPDATE public.fundraising_campaigns c
     SET goal_reached_at = reached.reached_at
    FROM reached
   WHERE c.id = reached.campaign_id
     AND c.goal_reached_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'goal_reached_at backfilled for % campaign(s)', n;

  IF has_trg THEN
    ALTER TABLE public.fundraising_campaigns ENABLE TRIGGER trg_fundraising_campaigns_updated_at;
  END IF;
END $$;

-- =============================================
-- C. NOTIFICATION READ STATE (one row per user)
-- =============================================
-- Written only by the backend (GET/PUT /api/notifications/read-state, scoped to
-- the signed-in user). read_ids: opaque inbox item ids, newest first, capped by
-- the backend at 500 (the CHECK is a hard ceiling). last_seen_at: items at or
-- before it count as read. Deleted with the user.
CREATE TABLE IF NOT EXISTS public.notification_reads (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  last_seen_at TIMESTAMPTZ,
  read_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.notification_reads'::regclass
                   AND conname = 'notification_reads_read_ids_array') THEN
    ALTER TABLE public.notification_reads
      ADD CONSTRAINT notification_reads_read_ids_array CHECK (
        CASE WHEN jsonb_typeof(read_ids) = 'array' THEN jsonb_array_length(read_ids) <= 1000 ELSE FALSE END
      );
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_notification_reads_updated_at ON public.notification_reads;
CREATE TRIGGER trg_notification_reads_updated_at
  BEFORE UPDATE ON public.notification_reads
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- =============================================
-- D. RLS, GRANTS, POSTGREST RELOAD
-- =============================================
-- Backend-only access model: RLS on, NO policies; the service_role key bypasses RLS.
ALTER TABLE public.notification_reads ENABLE ROW LEVEL SECURITY;
GRANT ALL ON TABLE public.notification_reads TO service_role;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;

-- Supabase grants anon / authenticated on new public tables by default. RLS
-- without policies already blocks them; revoke as well (only where the roles exist).
DO $$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.notification_reads FROM %I', role_name);
    END IF;
  END LOOP;
END $$;

-- Refresh PostgREST's schema cache (new columns and table). Inside the
-- transaction, so it is only sent if everything above commits.
NOTIFY pgrst, 'reload schema';

COMMIT;
