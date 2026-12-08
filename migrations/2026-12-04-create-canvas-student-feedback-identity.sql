-- Canvas Assessment Feedback
-- Secure one-to-one mapping between an authenticated SIS student
-- and their verified Canvas student record.
--
-- This table is accessible only to the server-side service role.
-- Students cannot create or change their own identity mappings
-- through direct Supabase table access.

BEGIN;

CREATE TABLE IF NOT EXISTS public.canvas_student_identity_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    sis_student_id UUID NOT NULL
        REFERENCES public.students(id)
        ON DELETE CASCADE,

    canvas_student_id UUID NOT NULL
        REFERENCES public.canvas_students(id)
        ON DELETE CASCADE,

    verified_email TEXT NOT NULL,

    verification_method TEXT NOT NULL
        DEFAULT 'canvas_primary_email'
        CHECK (verification_method = 'canvas_primary_email'),

    linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT canvas_student_identity_links_sis_unique
        UNIQUE (sis_student_id),

    CONSTRAINT canvas_student_identity_links_canvas_unique
        UNIQUE (canvas_student_id)
);

CREATE INDEX IF NOT EXISTS
    idx_canvas_student_identity_links_sis_student
    ON public.canvas_student_identity_links(sis_student_id);

CREATE INDEX IF NOT EXISTS
    idx_canvas_student_identity_links_canvas_student
    ON public.canvas_student_identity_links(canvas_student_id);

ALTER TABLE public.canvas_student_identity_links
    ENABLE ROW LEVEL SECURITY;

-- No direct access for browser-authenticated users.
REVOKE ALL ON TABLE public.canvas_student_identity_links
    FROM PUBLIC, anon, authenticated;

-- Server-side operations only.
GRANT ALL ON TABLE public.canvas_student_identity_links
    TO service_role;

COMMIT;
