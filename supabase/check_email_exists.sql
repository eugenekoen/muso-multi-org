-- ============================================================================
-- Deprecated: check_email_exists(text) revoked to prevent email enumeration.
-- Matches Section 4 of part1_security_and_fixes.sql (idempotent).
-- ============================================================================

DO $$
BEGIN
  IF to_regprocedure('public.check_email_exists(text)') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.check_email_exists(text) FROM PUBLIC, anon, authenticated';
  END IF;
END $$;
