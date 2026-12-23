-- Canvas Examiner lifecycle, completion declarations and durable publication time.
-- Apply manually after validating against the test database.

BEGIN;

ALTER TABLE public.canvas_grade_publish_jobs
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

-- Backfill only jobs already marked published. Their exact historical publication
-- time is not available, so updated_at is the best existing confirmation timestamp.
UPDATE public.canvas_grade_publish_jobs
SET published_at = updated_at
WHERE status = 'published'
  AND published_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_canvas_grade_publish_jobs_published_at
  ON public.canvas_grade_publish_jobs (published_at DESC)
  WHERE status = 'published';

-- No FK to examiners or allocations: declarations must remain visible after
-- Examiner deactivation or allocation removal.
CREATE TABLE IF NOT EXISTS public.canvas_examiner_completion_declarations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examiner_id UUID NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('canvas_bachelor', 'canvas_masters')),
  submitted_by TEXT NOT NULL,
  declared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  eligible_count INTEGER NOT NULL CHECK (eligible_count >= 0),
  graded_count INTEGER NOT NULL CHECK (graded_count >= 0),
  remaining_count INTEGER NOT NULL CHECK (remaining_count >= 0),
  published_count INTEGER NOT NULL CHECK (published_count >= 0),
  explanation TEXT,
  CONSTRAINT canvas_examiner_completion_counts_check
    CHECK (
      graded_count <= eligible_count
      AND remaining_count = eligible_count - graded_count
      AND published_count <= graded_count
    ),
  CONSTRAINT canvas_examiner_completion_explanation_check
    CHECK (remaining_count = 0 OR NULLIF(BTRIM(explanation), '') IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_canvas_examiner_completion_examiner_scope
  ON public.canvas_examiner_completion_declarations
    (examiner_id, scope, declared_at DESC);

ALTER TABLE public.canvas_examiner_completion_declarations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS canvas_examiner_completion_admin_read
  ON public.canvas_examiner_completion_declarations;
CREATE POLICY canvas_examiner_completion_admin_read
  ON public.canvas_examiner_completion_declarations
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS canvas_examiner_completion_self_read
  ON public.canvas_examiner_completion_declarations;
CREATE POLICY canvas_examiner_completion_self_read
  ON public.canvas_examiner_completion_declarations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.examiners e
      JOIN public.faculty f
        ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
       AND f.is_active = TRUE
       AND f.staff_type = 'teaching'
      WHERE e.id = canvas_examiner_completion_declarations.examiner_id
        AND e.is_active = TRUE
        AND LOWER(BTRIM(e.email)) = LOWER(BTRIM(auth.email()))
    )
  );

REVOKE ALL PRIVILEGES
  ON TABLE public.canvas_examiner_completion_declarations
  FROM PUBLIC, anon, authenticated;

GRANT SELECT
  ON TABLE public.canvas_examiner_completion_declarations
  TO authenticated;

GRANT ALL PRIVILEGES
  ON TABLE public.canvas_examiner_completion_declarations
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_canvas_examiner_completion_declaration(
  p_examiner_id UUID,
  p_scope TEXT,
  p_submitted_by TEXT,
  p_explanation TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_eligible INTEGER := 0;
  v_graded INTEGER := 0;
  v_published INTEGER := 0;
  v_remaining INTEGER := 0;
  v_declaration public.canvas_examiner_completion_declarations%ROWTYPE;
BEGIN
  IF p_scope IS NULL
     OR p_scope NOT IN ('canvas_bachelor', 'canvas_masters') THEN
    RAISE EXCEPTION 'Invalid Canvas assessment scope.'
      USING ERRCODE = '22023';
  END IF;

  IF p_examiner_id IS NULL
     OR NULLIF(BTRIM(p_submitted_by), '') IS NULL THEN
    RAISE EXCEPTION 'Examiner and submitting identity are required.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.examiners e
    JOIN public.faculty f
      ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
     AND f.is_active = TRUE
     AND f.staff_type = 'teaching'
    WHERE e.id = p_examiner_id
      AND e.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'The Examiner must have an active teaching Faculty identity.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.canvas_assessment_examiners es
    WHERE es.examiner_id = p_examiner_id
      AND es.scope = p_scope
  ) THEN
    RAISE EXCEPTION 'The Examiner is not assigned to this assessment scope.'
      USING ERRCODE = '42501';
  END IF;

  -- Count only latest submissions in currently assigned, globally enabled
  -- assessment assignments. Never accept counts from the browser.
  WITH eligible AS (
    SELECT s.id
    FROM public.canvas_submission_attempts s
    JOIN public.canvas_assessment_examiner_assignments ea
      ON ea.examiner_id = p_examiner_id
     AND ea.scope = p_scope
     AND ea.canvas_course_id = s.canvas_course_id
     AND ea.canvas_assignment_id = s.canvas_assignment_id
    JOIN public.canvas_assessment_examiner_courses ec
      ON ec.examiner_id = ea.examiner_id
     AND ec.scope = ea.scope
     AND ec.canvas_course_id = ea.canvas_course_id
    JOIN public.canvas_assessment_examiners es
      ON es.examiner_id = ec.examiner_id
     AND es.scope = ec.scope
    JOIN public.canvas_assessment_courses gc
      ON gc.scope = ec.scope
     AND gc.canvas_course_id = ec.canvas_course_id
     AND gc.is_enabled = TRUE
    JOIN public.canvas_assessment_assignments ga
      ON ga.scope = ea.scope
     AND ga.canvas_course_id = ea.canvas_course_id
     AND ga.canvas_assignment_id = ea.canvas_assignment_id
     AND ga.is_assessment = TRUE
    WHERE s.is_latest = TRUE
      AND ea.scope = p_scope
  ),
  latest_reviews AS (
    SELECT DISTINCT ON (r.submission_attempt_id)
      r.submission_attempt_id,
      r.id AS review_id
    FROM public.canvas_examiner_reviews r
    JOIN eligible e ON e.id = r.submission_attempt_id
    WHERE r.examiner_id = p_examiner_id
    ORDER BY r.submission_attempt_id, r.created_at DESC, r.id DESC
  ),
  counts AS (
    SELECT
      (SELECT COUNT(*)::INTEGER FROM eligible) AS eligible_count,
      (SELECT COUNT(*)::INTEGER
       FROM latest_reviews lr
       JOIN public.canvas_examiner_reviews r ON r.id = lr.review_id
       WHERE r.status = 'approved') AS graded_count,
      (SELECT COUNT(DISTINCT lr.submission_attempt_id)::INTEGER
       FROM latest_reviews lr
       JOIN public.canvas_examiner_reviews r ON r.id = lr.review_id
       JOIN public.canvas_grade_publish_jobs pj ON pj.review_id = r.id
       WHERE r.status = 'approved'
         AND pj.status = 'published') AS published_count
  )
  SELECT eligible_count, graded_count, published_count
  INTO v_eligible, v_graded, v_published
  FROM counts;

  v_remaining := GREATEST(v_eligible - v_graded, 0);

  IF v_remaining > 0 AND NULLIF(BTRIM(p_explanation), '') IS NULL THEN
    RAISE EXCEPTION 'An explanation is required while eligible submissions remain ungraded.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.canvas_examiner_completion_declarations (
    examiner_id,
    scope,
    submitted_by,
    eligible_count,
    graded_count,
    remaining_count,
    published_count,
    explanation
  )
  VALUES (
    p_examiner_id,
    p_scope,
    BTRIM(p_submitted_by),
    v_eligible,
    v_graded,
    v_remaining,
    v_published,
    NULLIF(BTRIM(p_explanation), '')
  )
  RETURNING * INTO v_declaration;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_declaration.id,
    'examinerId', v_declaration.examiner_id,
    'scope', v_declaration.scope,
    'declaredAt', v_declaration.declared_at,
    'eligibleCount', v_declaration.eligible_count,
    'gradedCount', v_declaration.graded_count,
    'remainingCount', v_declaration.remaining_count,
    'publishedCount', v_declaration.published_count,
    'explanation', v_declaration.explanation
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_canvas_examiner_completion_declaration(
  UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_canvas_examiner_completion_declaration(
  UUID, TEXT, TEXT, TEXT
) TO service_role;

COMMIT;
