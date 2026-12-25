-- ============================================================================
-- Multi-Setlist Support RLS & Index Script (Idempotent / Safe to Re-run)
-- Preserves Master Admin access for eugenekoenn@gmail.com via is_master_admin().
-- Run in Supabase SQL Editor.
-- ============================================================================

-- Ensure unique index on (organization_id, label) for multi-setlist upserts
CREATE UNIQUE INDEX IF NOT EXISTS idx_setlists_org_label
  ON public.setlists (organization_id, label);

-- Allow org Admins to delete custom setlists in their enabled organization
DROP POLICY IF EXISTS "Allow org admins to delete setlists" ON public.setlists;
CREATE POLICY "Allow org admins to delete setlists"
  ON public.setlists
  FOR DELETE
  TO authenticated
  USING (
    label <> 'current_weekend'
    AND EXISTS (
      SELECT 1
      FROM public.organization_members om
      JOIN public.organizations o ON o.id = om.organization_id
      WHERE om.organization_id = setlists.organization_id
        AND om.user_id = auth.uid()
        AND LOWER(om.role) = 'admin'
        AND (o.is_disabled IS NULL OR o.is_disabled = false)
    )
  );

-- Allow Master Admin (eugenekoenn@gmail.com) full access to all setlists
DROP POLICY IF EXISTS "Allow master admin full access to setlists" ON public.setlists;
CREATE POLICY "Allow master admin full access to setlists"
  ON public.setlists
  FOR ALL
  TO authenticated
  USING (public.is_master_admin())
  WITH CHECK (public.is_master_admin());
