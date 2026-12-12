-- Dedicated, short-lived sessions for administrators testing
-- Canvas Assessment Feedback as an explicitly authorized student.
-- These sessions do not create or modify student Canvas identity links.

CREATE TABLE IF NOT EXISTS public.canvas_feedback_admin_test_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  admin_email TEXT NOT NULL,
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  student_email TEXT NOT NULL,

  canvas_user_id BIGINT NOT NULL,
  canvas_student_id UUID NOT NULL
    REFERENCES public.canvas_students(id) ON DELETE CASCADE,

  canvas_course_id BIGINT NOT NULL,

  reason TEXT NOT NULL,
  student_authorized BOOLEAN NOT NULL DEFAULT FALSE,

  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'ended', 'expired')),

  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,

  CONSTRAINT canvas_feedback_admin_test_authorized
    CHECK (student_authorized = TRUE),

  CONSTRAINT canvas_feedback_admin_test_expiry
    CHECK (expires_at > started_at)
);

CREATE INDEX IF NOT EXISTS idx_canvas_feedback_admin_test_admin
  ON public.canvas_feedback_admin_test_sessions
  (admin_email, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_canvas_feedback_admin_test_student
  ON public.canvas_feedback_admin_test_sessions
  (student_id, started_at DESC);

-- An administrator can have only one active test session at a time.
CREATE UNIQUE INDEX IF NOT EXISTS
  uq_canvas_feedback_admin_test_active_admin
  ON public.canvas_feedback_admin_test_sessions (admin_email)
  WHERE status = 'active' AND ended_at IS NULL;

ALTER TABLE public.canvas_feedback_admin_test_sessions
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.canvas_feedback_admin_test_sessions
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.canvas_feedback_admin_test_sessions
  TO service_role;

COMMENT ON TABLE public.canvas_feedback_admin_test_sessions IS
  'Auditable, temporary administrator sessions for testing Canvas Assessment Feedback against one verified student identity and course. Does not replace student identity links.';
