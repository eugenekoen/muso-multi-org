-- ============================================================================
-- Normalized Organization Code Lookup, Unique Index, & Atomic Join RPC
-- Matches Section 3 of part1_security_and_fixes.sql (idempotent).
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
