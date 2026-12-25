-- ============================================================================
-- Platform / Master Admin & Organization RLS Policies
-- Matches Sections 1 & 2 of part1_security_and_fixes.sql (idempotent).
-- Preserves Master Admin access for eugenekoenn@gmail.com.
-- ============================================================================

-- 1. Platform admins table & helper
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

-- 2. Trigger preventing non-master users from modifying protected org fields
-- Intentionally SECURITY INVOKER so current_user reflects the caller role.
CREATE OR REPLACE FUNCTION public.protect_organization_admin_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin')
     OR public.is_master_admin() THEN
    RETURN NEW;
  END IF;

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

-- 3. Enable UPDATE for organization members with 'Admin' role (enabled orgs only)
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

-- 4. Master Admin can always manage all organizations
DROP POLICY IF EXISTS "Allow master admin to update all organizations" ON public.organizations;
CREATE POLICY "Allow master admin to update all organizations"
  ON public.organizations
  FOR ALL
  TO authenticated
  USING (public.is_master_admin())
  WITH CHECK (public.is_master_admin());
