-- PROPOSAL ONLY — NOT EXECUTED.
-- Stores Qwasar optional-track progress independently of primary SIS seasons.
BEGIN;

CREATE TABLE IF NOT EXISTS public.student_extra_track_progress (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
    student_username text NOT NULL DEFAULT '',
    student_email text NOT NULL DEFAULT '',
    student_first_name text NOT NULL DEFAULT '',
    student_last_name text NOT NULL DEFAULT '',
    track_slug text NOT NULL,
    track_name text NOT NULL,
    raw_track_label text,
    progress_percentage numeric(5,2),
    observed_projects jsonb NOT NULL DEFAULT '[]'::jsonb,
    scraped_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT student_extra_track_progress_percentage_check
        CHECK (progress_percentage IS NULL OR progress_percentage BETWEEN 0 AND 100),
    CONSTRAINT student_extra_track_progress_student_track_unique
        UNIQUE (student_id, track_slug)
);

CREATE INDEX IF NOT EXISTS idx_student_extra_track_progress_student
    ON public.student_extra_track_progress(student_id);
CREATE INDEX IF NOT EXISTS idx_student_extra_track_progress_scraped
    ON public.student_extra_track_progress(scraped_at DESC);

ALTER TABLE public.student_extra_track_progress ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can manage extra track progress"
    ON public.student_extra_track_progress;
CREATE POLICY "Admins can manage extra track progress"
    ON public.student_extra_track_progress
    FOR ALL TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Students can view own extra track progress"
    ON public.student_extra_track_progress;
CREATE POLICY "Students can view own extra track progress"
    ON public.student_extra_track_progress
    FOR SELECT TO authenticated
    USING (student_id = public.my_student_id());

GRANT SELECT ON public.student_extra_track_progress TO authenticated;
GRANT ALL ON public.student_extra_track_progress TO service_role;

COMMIT;
