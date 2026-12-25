-- ============================================================================
-- Part 1: Consolidated Idempotent Security & Integrity Fixes
-- Run safely in Supabase SQL Editor (re-runnable without errors).
-- Preserves Master Admin access for eugenekoenn@gmail.com.
-- ============================================================================

-- ============================================================================
-- Section 1: Platform / Master Admin Table & Helper
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.platform_admins (
  email TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own platform_admin row" ON public.platform_admins;
CREATE POLICY "Users can read own platform_admin row"
  ON public.platform_admins
  FOR SELECT
  TO authenticated
  USING (LOWER(email) = LOWER(COALESCE(auth.jwt() ->> 'email', '')));

-- No client INSERT / UPDATE / DELETE policies on public.platform_admins.

INSERT INTO public.platform_admins (email)
VALUES ('eugenekoenn@gmail.com')
ON CONFLICT (email) DO NOTHING;

CREATE OR REPLACE FUNCTION public.is_master_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT LOWER(COALESCE(auth.jwt() ->> 'email', '')) = 'eugenekoenn@gmail.com'
    OR EXISTS (
      SELECT 1
      FROM public.platform_admins
      WHERE LOWER(email) = LOWER(COALESCE(auth.jwt() ->> 'email', ''))
    );
$$;

REVOKE ALL ON FUNCTION public.is_master_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_master_admin() TO authenticated;

COMMENT ON FUNCTION public.is_master_admin() IS 'Returns true if the current authenticated user is a platform master admin.';

-- ============================================================================
-- Section 2: Protect public.organizations from Billing/Code Bypass + Update RLS
-- ============================================================================

-- Ensure is_disabled column exists before attaching trigger/policies.
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS is_disabled BOOLEAN DEFAULT false;

-- Intentionally SECURITY INVOKER (default) so current_user reflects the caller
-- (e.g. 'authenticated' vs 'postgres'/'supabase_admin') while is_master_admin()
-- runs as SECURITY DEFINER.
CREATE OR REPLACE FUNCTION public.protect_organization_admin_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Allow service_role, SQL Editor / database admin roles, and master admins
  IF auth.role() = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin')
     OR public.is_master_admin() THEN
    RETURN NEW;
  END IF;

  -- Block non-master updates to disabled orgs or protected administrative fields
  IF OLD.is_disabled IS TRUE
     OR NEW.is_disabled IS DISTINCT FROM OLD.is_disabled
     OR NEW.signup_code IS DISTINCT FROM OLD.signup_code
     OR NEW.name IS DISTINCT FROM OLD.name THEN
    RAISE EXCEPTION 'Only master admin can modify organization status, signup code, or name'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_organization_admin_fields ON public.organizations;
CREATE TRIGGER protect_organization_admin_fields
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_organization_admin_fields();

DROP POLICY IF EXISTS "Allow admins to update their organization" ON public.organizations;
CREATE POLICY "Allow admins to update their organization"
  ON public.organizations
  FOR UPDATE
  TO authenticated
  USING (
    (is_disabled IS NULL OR is_disabled = false)
    AND EXISTS (
      SELECT 1
      FROM public.organization_members
      WHERE organization_members.organization_id = organizations.id
        AND organization_members.user_id = auth.uid()
        AND organization_members.role = 'Admin'
    )
  )
  WITH CHECK (
    (is_disabled IS NULL OR is_disabled = false)
    AND EXISTS (
      SELECT 1
      FROM public.organization_members
      WHERE organization_members.organization_id = organizations.id
        AND organization_members.user_id = auth.uid()
        AND organization_members.role = 'Admin'
    )
  );

DROP POLICY IF EXISTS "Allow master admin to update all organizations" ON public.organizations;
CREATE POLICY "Allow master admin to update all organizations"
  ON public.organizations
  FOR ALL
  TO authenticated
  USING (public.is_master_admin())
  WITH CHECK (public.is_master_admin());

-- ============================================================================
-- Section 3: Fix get_org_by_code Regex Bug + Unique Index + Atomic Join RPC
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_org_by_code(text);

CREATE FUNCTION public.get_org_by_code(code_input text)
RETURNS TABLE(id uuid, name text, signup_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm text;
BEGIN
  -- Uppercase BEFORE stripping non-alphanumeric chars so lowercase letters are preserved
  v_norm := REGEXP_REPLACE(UPPER(TRIM(COALESCE(code_input, ''))), '[^A-Z0-9]', '', 'g');
  IF v_norm = '' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    o.id,
    o.name,
    o.signup_code
  FROM public.organizations o
  WHERE REGEXP_REPLACE(UPPER(o.signup_code), '[^A-Z0-9]', '', 'g') = v_norm
    AND (o.is_disabled IS NULL OR o.is_disabled = false);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_org_by_code(text) TO anon, authenticated;

COMMENT ON FUNCTION public.get_org_by_code(text) IS 'Retrieves enabled organization(s) by normalized signup code (case- and punctuation-insensitive).';

-- Safely create unique index on normalized signup_code only if no duplicates exist
DO $$
DECLARE
  v_dups text;
BEGIN
  SELECT string_agg(norm_code || ' (' || cnt || ')', ', ' ORDER BY norm_code)
  INTO v_dups
  FROM (
    SELECT
      REGEXP_REPLACE(UPPER(signup_code), '[^A-Z0-9]', '', 'g') AS norm_code,
      COUNT(*) AS cnt
    FROM public.organizations
    WHERE signup_code IS NOT NULL
      AND signup_code <> ''
    GROUP BY 1
    HAVING COUNT(*) > 1
  ) dup;

  IF v_dups IS NOT NULL THEN
    RAISE NOTICE 'Skipping unique index idx_organizations_normalized_signup_code due to duplicate normalized signup_code values: %', v_dups;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_normalized_signup_code
      ON public.organizations (REGEXP_REPLACE(UPPER(signup_code), '[^A-Z0-9]', '', 'g'))
      WHERE signup_code IS NOT NULL AND signup_code <> '';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.join_organization_by_code(p_code text)
RETURNS TABLE(organization_id uuid, organization_name text, assigned_role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_norm text;
  v_org RECORD;
  v_member_count bigint;
  v_role text;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_norm := REGEXP_REPLACE(UPPER(TRIM(COALESCE(p_code, ''))), '[^A-Z0-9]', '', 'g');
  IF v_norm = '' THEN
    RETURN;
  END IF;

  SELECT o.id, o.name
  INTO v_org
  FROM public.organizations o
  WHERE REGEXP_REPLACE(UPPER(o.signup_code), '[^A-Z0-9]', '', 'g') = v_norm
    AND (o.is_disabled IS NULL OR o.is_disabled = false)
  ORDER BY o.id
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.organization_id = v_org.id
      AND om.user_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'Already a member' USING ERRCODE = '23505';
  END IF;

  SELECT COUNT(*)
  INTO v_member_count
  FROM public.organization_members om
  WHERE om.organization_id = v_org.id;

  v_role := CASE WHEN v_member_count = 0 THEN 'Admin' ELSE 'User' END;

  INSERT INTO public.organization_members (organization_id, user_id, role)
  VALUES (v_org.id, v_user_id, v_role);

  RETURN QUERY SELECT v_org.id, v_org.name, v_role;
END;
$$;

REVOKE ALL ON FUNCTION public.join_organization_by_code(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_organization_by_code(text) TO authenticated;

COMMENT ON FUNCTION public.join_organization_by_code(text) IS 'Atomically joins the authenticated user to an enabled organization by normalized signup code. First member becomes Admin; raises 23505 if already a member.';

-- ============================================================================
-- Section 4: Remove Email Enumeration Oracle & Fix Signup Profile Creation
-- ============================================================================

DO $$
BEGIN
  IF to_regprocedure('public.check_email_exists(text)') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.check_email_exists(text) FROM PUBLIC, anon, authenticated';
  END IF;
END $$;

-- Ensure calendar_token column exists before creating profile trigger / backfilling
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND column_name = 'calendar_token'
  ) THEN
    ALTER TABLE public.profiles ADD COLUMN calendar_token UUID DEFAULT gen_random_uuid();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_profiles_calendar_token ON public.profiles(calendar_token);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, calendar_token)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data ->> 'full_name'), ''), split_part(COALESCE(NEW.email, ''), '@', 1)),
    NEW.email,
    gen_random_uuid()
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = COALESCE(NULLIF(public.profiles.full_name, ''), EXCLUDED.full_name),
    email = COALESCE(public.profiles.email, EXCLUDED.email);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Backfill any existing auth.users missing a public.profiles row
INSERT INTO public.profiles (id, full_name, email, calendar_token)
SELECT
  u.id,
  COALESCE(NULLIF(TRIM(u.raw_user_meta_data ->> 'full_name'), ''), split_part(COALESCE(u.email, ''), '@', 1)),
  u.email,
  gen_random_uuid()
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
WHERE p.id IS NULL
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- Section 5: reminder_logs Idempotency Table
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.reminder_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id UUID NOT NULL,
  user_id UUID NOT NULL,
  service_date DATE NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, user_id, service_date)
);

ALTER TABLE public.reminder_logs ENABLE ROW LEVEL SECURITY;

-- No anon/authenticated policies; service_role bypasses RLS.

-- ============================================================================
-- Section 6: Fix & Lock Down get_user_schedule_by_calendar_token(UUID)
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_user_schedule_by_calendar_token(uuid);

CREATE OR REPLACE FUNCTION public.get_user_schedule_by_calendar_token(p_token UUID)
RETURNS TABLE (
  user_id UUID,
  user_name TEXT,
  schedule_id UUID,
  organization_id UUID,
  organization_name TEXT,
  service_date DATE,
  assigned_roles JSONB,
  all_team JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_name TEXT;
BEGIN
  IF p_token IS NULL THEN
    RETURN;
  END IF;

  -- Look up user by calendar token (do not expose email)
  SELECT p.id, p.full_name INTO v_user_id, v_name
  FROM public.profiles p
  WHERE p.calendar_token = p_token;

  IF v_user_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH matching_schedules AS (
    SELECT
      s.id AS sched_id,
      s.organization_id AS org_id,
      o.name AS org_name,
      s.service_date AS s_date,
      s.leader_id,
      s.bass_id,
      s.keys_id,
      s.piano_id,
      s.drums_id,
      s.sound_id,
      s.av_id,
      s.guitar_ids,
      s.vocals_ids,
      s.custom_roles
    FROM public.service_schedules s
    JOIN public.organizations o ON s.organization_id = o.id
    JOIN public.organization_members om
      ON om.organization_id = s.organization_id
     AND om.user_id = v_user_id
    WHERE (o.is_disabled IS NULL OR o.is_disabled = false)
      AND s.service_date BETWEEN (CURRENT_DATE - INTERVAL '30 days')::date
                             AND (CURRENT_DATE + INTERVAL '180 days')::date
      AND (
        s.leader_id = v_user_id OR
        s.bass_id = v_user_id OR
        s.keys_id = v_user_id OR
        s.piano_id = v_user_id OR
        s.drums_id = v_user_id OR
        s.sound_id = v_user_id OR
        s.av_id = v_user_id OR
        (s.guitar_ids IS NOT NULL AND v_user_id = ANY(s.guitar_ids)) OR
        (s.vocals_ids IS NOT NULL AND v_user_id = ANY(s.vocals_ids)) OR
        EXISTS (
          SELECT 1
          FROM jsonb_each(
            CASE
              WHEN jsonb_typeof(s.custom_roles) = 'object' THEN s.custom_roles
              ELSE '{}'::jsonb
            END
          ) AS cr(role_key, role_val)
          WHERE (jsonb_typeof(cr.role_val) = 'string' AND cr.role_val #>> '{}' = v_user_id::text)
             OR (
               jsonb_typeof(cr.role_val) = 'array'
               AND EXISTS (
                 SELECT 1
                 FROM jsonb_array_elements_text(cr.role_val) AS elem
                 WHERE elem = v_user_id::text
               )
             )
        )
      )
  )
  SELECT
    v_user_id,
    v_name,
    ms.sched_id,
    ms.org_id,
    ms.org_name,
    ms.s_date,
    -- Assigned roles JSON array for this specific user
    (
      SELECT COALESCE(jsonb_agg(role_name), '[]'::jsonb)
      FROM (
        SELECT 'Worship Leader' AS role_name WHERE ms.leader_id = v_user_id
        UNION ALL SELECT 'Bass' WHERE ms.bass_id = v_user_id
        UNION ALL SELECT 'Keys' WHERE ms.keys_id = v_user_id
        UNION ALL SELECT 'Piano' WHERE ms.piano_id = v_user_id
        UNION ALL SELECT 'Drums' WHERE ms.drums_id = v_user_id
        UNION ALL SELECT 'Sound' WHERE ms.sound_id = v_user_id
        UNION ALL SELECT 'AV' WHERE ms.av_id = v_user_id
        UNION ALL SELECT 'Guitar' WHERE ms.guitar_ids IS NOT NULL AND v_user_id = ANY(ms.guitar_ids)
        UNION ALL SELECT 'Vocals' WHERE ms.vocals_ids IS NOT NULL AND v_user_id = ANY(ms.vocals_ids)
        UNION ALL
        SELECT cr.role_key
        FROM jsonb_each(
          CASE
            WHEN jsonb_typeof(ms.custom_roles) = 'object' THEN ms.custom_roles
            ELSE '{}'::jsonb
          END
        ) AS cr(role_key, role_val)
        WHERE (jsonb_typeof(cr.role_val) = 'string' AND cr.role_val #>> '{}' = v_user_id::text)
           OR (
             jsonb_typeof(cr.role_val) = 'array'
             AND EXISTS (
               SELECT 1
               FROM jsonb_array_elements_text(cr.role_val) AS elem
               WHERE elem = v_user_id::text
             )
           )
      ) roles_sub
    ) AS assigned_roles,
    -- Complete team JSON for this service
    jsonb_build_object(
      'leader', ms.leader_id,
      'bass', ms.bass_id,
      'keys', ms.keys_id,
      'piano', ms.piano_id,
      'drums', ms.drums_id,
      'sound', ms.sound_id,
      'av', ms.av_id,
      'guitars', ms.guitar_ids,
      'vocals', ms.vocals_ids,
      'custom', ms.custom_roles
    ) AS all_team
  FROM matching_schedules ms
  ORDER BY ms.s_date ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_schedule_by_calendar_token(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_schedule_by_calendar_token(UUID) TO service_role;

COMMENT ON FUNCTION public.get_user_schedule_by_calendar_token(UUID) IS 'Service-role only RPC returning bounded scheduled services and role assignments for an active member matching a calendar token (without exposing email).';
