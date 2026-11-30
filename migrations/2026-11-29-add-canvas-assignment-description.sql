-- Preserve Canvas assignment instructions for evidence-based AI assessment.
-- Additive only: existing assignment rows and selections are unchanged.

ALTER TABLE public.canvas_assignments
  ADD COLUMN IF NOT EXISTS description TEXT;
