-- Enforce individual Examiner course and assignment allocations
-- inside the review and publication transaction boundaries.
-- Historical migrations remain unchanged.

BEGIN;

-- Remove the legacy review overload so it cannot bypass individual grants.
DROP FUNCTION IF EXISTS public.create_canvas_examiner_review(
  UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT
);

CREATE OR REPLACE FUNCTION public.create_canvas_examiner_review(
  p_grading_result_id UUID,
  p_submission_attempt_id UUID,
  p_examiner_id UUID,
  p_status TEXT,
  p_review_score NUMERIC,
  p_review_grade TEXT,
  p_examiner_feedback TEXT,
  p_examiner_criteria JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_attempt public.canvas_submission_attempts%ROWTYPE;
  v_result public.canvas_ai_grading_results%ROWTYPE;
  v_job public.canvas_ai_grading_jobs%ROWTYPE;
  v_review public.canvas_examiner_reviews%ROWTYPE;

  v_source_item JSONB;
  v_examiner_item JSONB;
  v_saved_criteria JSONB := '[]'::JSONB;

  v_source_count INTEGER := 0;
  v_submitted_count INTEGER := 0;
  v_distinct_count INTEGER := 0;

  v_source_id TEXT;
  v_examiner_id TEXT;
  v_source_max NUMERIC;
  v_examiner_max NUMERIC;
  v_criterion_score NUMERIC;

  v_source_maximum NUMERIC := 0;
  v_submitted_maximum NUMERIC := 0;
  v_criterion_total NUMERIC := 0;
  v_effective_score NUMERIC;

  v_criterion_feedback TEXT;
  v_criterion_name TEXT;
  v_criterion_description TEXT;

  v_maximum NUMERIC;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('draft', 'approved') THEN
    RAISE EXCEPTION 'Invalid Examiner review status.'
      USING ERRCODE = '22023';
  END IF;

  IF p_submission_attempt_id IS NULL
     OR p_grading_result_id IS NULL
     OR p_examiner_id IS NULL THEN
    RAISE EXCEPTION 'Attempt, grading result and Examiner are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_examiner_criteria IS NULL
     OR jsonb_typeof(p_examiner_criteria) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_examiner_criteria) = 0 THEN
    RAISE EXCEPTION 'Examiner criteria must be a non-empty JSON array.'
      USING ERRCODE = '22023';
  END IF;

  IF p_review_score IS NULL
     OR p_review_score < 0
     OR p_review_score::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'Every Examiner review requires a finite non-negative score.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize reviews for the same attempt. Approved reviews remain
  -- immutable; subsequent edits must create a new review revision.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_submission_attempt_id::TEXT, 0)
  );

  SELECT *
  INTO v_attempt
  FROM public.canvas_submission_attempts
  WHERE id = p_submission_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Submission attempt not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Examiner must be active, linked to active teaching Faculty, and assigned
  -- to the enabled assessment course and assessment assignment.
  IF NOT EXISTS (
    SELECT 1
    FROM public.examiners e
    JOIN public.faculty f
      ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
    JOIN public.canvas_assessment_examiners ae
      ON ae.examiner_id = e.id
    JOIN public.canvas_assessment_examiner_courses ec
      ON ec.examiner_id = e.id
     AND ec.scope = ae.scope
     AND ec.canvas_course_id = v_attempt.canvas_course_id
    JOIN public.canvas_assessment_examiner_assignments ea
      ON ea.examiner_id = e.id
     AND ea.scope = ae.scope
     AND ea.canvas_course_id = v_attempt.canvas_course_id
     AND ea.canvas_assignment_id = v_attempt.canvas_assignment_id
    JOIN public.canvas_assessment_courses ac
      ON ac.scope = ae.scope
     AND ac.canvas_course_id = v_attempt.canvas_course_id
     AND ac.is_enabled = TRUE
    JOIN public.canvas_assessment_assignments aa
      ON aa.scope = ae.scope
     AND aa.canvas_course_id = v_attempt.canvas_course_id
     AND aa.canvas_assignment_id = v_attempt.canvas_assignment_id
     AND aa.is_assessment = TRUE
    WHERE e.id = p_examiner_id
      AND e.is_active = TRUE
      AND f.is_active = TRUE
      AND f.staff_type = 'teaching'
  ) THEN
    RAISE EXCEPTION
      'Examiner is not active or is not authorized for this assessment item.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_result
  FROM public.canvas_ai_grading_results
  WHERE id = p_grading_result_id
    AND submission_attempt_id = p_submission_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI grading result does not belong to this attempt.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_job
  FROM public.canvas_ai_grading_jobs
  WHERE id = v_result.job_id
    AND submission_attempt_id = p_submission_attempt_id
    AND status = 'completed';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI grading job must be completed before review.'
      USING ERRCODE = '55000';
  END IF;

  -- The AI result is the authoritative source for criterion identities and
  -- maximum scores. This works for both Canvas-rubric and rubric-free grading.
  IF jsonb_typeof(v_result.criterion_feedback) IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_result.criterion_feedback) = 0 THEN
    RAISE EXCEPTION 'The AI grading result has no criteria to review.'
      USING ERRCODE = '22023';
  END IF;

  v_source_count := jsonb_array_length(v_result.criterion_feedback);

  SELECT
    COUNT(*),
    COUNT(DISTINCT value->>'criterion_id')
  INTO v_submitted_count, v_distinct_count
  FROM jsonb_array_elements(p_examiner_criteria);

  IF v_submitted_count <> v_source_count
     OR v_distinct_count <> v_source_count
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements(p_examiner_criteria) AS submitted(value)
       WHERE jsonb_typeof(submitted.value) IS DISTINCT FROM 'object'
          OR NULLIF(BTRIM(submitted.value->>'criterion_id'), '') IS NULL
     ) THEN
    RAISE EXCEPTION 'Score every criterion exactly once.'
      USING ERRCODE = '22023';
  END IF;

  -- Source criteria must themselves have unique, non-empty identifiers.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_result.criterion_feedback) AS source(value)
    WHERE NULLIF(BTRIM(source.value->>'criterion_id'), '') IS NULL
  ) OR (
    SELECT COUNT(DISTINCT value->>'criterion_id')
    FROM jsonb_array_elements(v_result.criterion_feedback)
  ) <> v_source_count THEN
    RAISE EXCEPTION 'The AI result contains invalid or duplicate criterion identifiers.'
      USING ERRCODE = '22023';
  END IF;

  FOR v_source_item IN
    SELECT value
    FROM jsonb_array_elements(v_result.criterion_feedback)
  LOOP
    v_source_id := v_source_item->>'criterion_id';

    SELECT value
    INTO v_examiner_item
    FROM jsonb_array_elements(p_examiner_criteria)
    WHERE value->>'criterion_id' = v_source_id
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'An assessment criterion is missing from the Examiner review.'
        USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(v_examiner_item) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_examiner_item->'score') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_examiner_item->'max_score') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Criterion score and maximum score must be numeric.'
        USING ERRCODE = '22023';
    END IF;

    BEGIN
      v_criterion_score := (v_examiner_item->>'score')::NUMERIC;
      v_examiner_max := (v_examiner_item->>'max_score')::NUMERIC;
      v_source_max := (v_source_item->>'max_score')::NUMERIC;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Criterion scores and maximum scores must be valid numbers.'
        USING ERRCODE = '22023';
    END;

    IF v_criterion_score IS NULL
       OR v_examiner_max IS NULL
       OR v_source_max IS NULL
       OR v_criterion_score::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR v_examiner_max::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR v_source_max::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR v_criterion_score < 0
       OR v_source_max <= 0
       OR v_examiner_max <= 0
       OR v_criterion_score > v_examiner_max THEN
      RAISE EXCEPTION 'A criterion score or maximum is outside its permitted range.'
        USING ERRCODE = '22023';
    END IF;

    -- Prevent changing criterion names or descriptions into unbounded content.
    v_criterion_name := COALESCE(v_examiner_item->>'criterion_name', '');
    v_criterion_description := COALESCE(v_examiner_item->>'description', '');

    IF NULLIF(BTRIM(v_criterion_name), '') IS NULL
       OR LENGTH(v_criterion_name) > 300
       OR LENGTH(v_criterion_description) > 4000 THEN
      RAISE EXCEPTION 'Criterion name must be non-empty and names/descriptions must remain within their permitted lengths.'
        USING ERRCODE = '22023';
    END IF;

    v_criterion_feedback := COALESCE(v_examiner_item->>'feedback', '');

    IF LENGTH(v_criterion_feedback) > 10000
       OR LENGTH(COALESCE(v_examiner_item->>'evidence', '')) > 6000 THEN
      RAISE EXCEPTION 'Criterion evidence or feedback exceeds its permitted length.'
        USING ERRCODE = '22023';
    END IF;

    v_source_maximum := v_source_maximum + v_source_max;
    v_submitted_maximum := v_submitted_maximum + v_examiner_max;
    v_criterion_total := v_criterion_total + v_criterion_score;

    -- Retain the complete new Examiner-edited criterion while also building
    -- the legacy criterion_reviews record used by existing audit consumers.
    v_saved_criteria := v_saved_criteria || jsonb_build_array(
      v_source_item || jsonb_build_object(
        'ai_score', v_source_item->'score',
        'ai_feedback', v_source_item->'feedback',
        'score', v_criterion_score,
        'feedback', v_criterion_feedback,
        'examiner_score', v_criterion_score,
        'examiner_feedback', v_criterion_feedback
      )
    );
  END LOOP;

  IF ABS(v_submitted_maximum - v_source_maximum) > 0.0001 THEN
    RAISE EXCEPTION 'Examiner criteria maximum scores must preserve the original total.'
      USING ERRCODE = '22023';
  END IF;

  v_effective_score := v_criterion_total;

  IF ABS(p_review_score - v_effective_score) > 0.0001 THEN
    RAISE EXCEPTION 'Overall score must equal the sum of the criterion scores.'
      USING ERRCODE = '22023';
  END IF;

  SELECT points_possible
  INTO v_maximum
  FROM public.canvas_assignments
  WHERE canvas_course_id = v_attempt.canvas_course_id
    AND canvas_assignment_id = v_attempt.canvas_assignment_id;

  IF NOT FOUND OR v_maximum IS NULL OR v_maximum < 0 THEN
    RAISE EXCEPTION 'Canvas assignment maximum score is unavailable.'
      USING ERRCODE = '55000';
  END IF;

  IF v_effective_score > v_maximum THEN
    RAISE EXCEPTION 'Review score exceeds the Canvas assignment maximum.'
      USING ERRCODE = '22023';
  END IF;

  IF p_status = 'approved'
     AND v_effective_score IS NULL
     AND NULLIF(BTRIM(p_review_grade), '') IS NULL THEN
    RAISE EXCEPTION 'An approved review requires a score or grade.'
      USING ERRCODE = '22023';
  END IF;

  -- Do not approve a new revision while an earlier Canvas publication
  -- remains queued, processing or awaiting reconciliation.
  IF p_status = 'approved' AND EXISTS (
    SELECT 1
    FROM public.canvas_grade_publish_jobs j
    JOIN public.canvas_examiner_reviews r ON r.id = j.review_id
    WHERE r.submission_attempt_id = p_submission_attempt_id
      AND j.status IN (
        'queued',
        'processing',
        'reconciliation_required'
      )
  ) THEN
    RAISE EXCEPTION
      'An unresolved Canvas publication exists for this submission attempt.'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.canvas_examiner_reviews (
    grading_result_id,
    submission_attempt_id,
    examiner_id,
    status,
    review_score,
    review_grade,
    approved_score,
    approved_grade,
    examiner_feedback,
    examiner_criteria,
    criterion_reviews,
    approved_at
  )
  VALUES (
    p_grading_result_id,
    p_submission_attempt_id,
    p_examiner_id,
    p_status,
    v_effective_score,
    NULLIF(BTRIM(p_review_grade), ''),
    CASE WHEN p_status = 'approved' THEN v_effective_score ELSE NULL END,
    CASE WHEN p_status = 'approved'
      THEN NULLIF(BTRIM(p_review_grade), '')
      ELSE NULL
    END,
    p_examiner_feedback,
    p_examiner_criteria,
    v_saved_criteria,
    CASE WHEN p_status = 'approved' THEN NOW() ELSE NULL END
  )
  RETURNING * INTO v_review;

  RETURN jsonb_build_object('review', to_jsonb(v_review));
END;
$$;

REVOKE ALL ON FUNCTION public.create_canvas_examiner_review(
  UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_canvas_examiner_review(
  UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT, JSONB
) TO service_role;

CREATE OR REPLACE FUNCTION public.begin_canvas_grade_publish(
  p_submission_attempt_id UUID,
  p_review_id UUID,
  p_examiner_id UUID,
  p_requested_by TEXT,
  p_locked_by TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_attempt public.canvas_submission_attempts%ROWTYPE;
  v_review public.canvas_examiner_reviews%ROWTYPE;
  v_latest_review_id UUID;
  v_job public.canvas_grade_publish_jobs%ROWTYPE;
BEGIN
  IF NULLIF(BTRIM(p_requested_by), '') IS NULL
     OR NULLIF(BTRIM(p_locked_by), '') IS NULL THEN
    RAISE EXCEPTION 'Publication requester and lock owner are required.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_submission_attempt_id::TEXT, 0)
  );

  SELECT *
  INTO v_attempt
  FROM public.canvas_submission_attempts
  WHERE id = p_submission_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Submission attempt not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.examiners e
    JOIN public.faculty f
      ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
    JOIN public.canvas_assessment_examiners ae
      ON ae.examiner_id = e.id
    JOIN public.canvas_assessment_examiner_courses ec
      ON ec.examiner_id = e.id
     AND ec.scope = ae.scope
     AND ec.canvas_course_id = v_attempt.canvas_course_id
    JOIN public.canvas_assessment_examiner_assignments ea
      ON ea.examiner_id = e.id
     AND ea.scope = ae.scope
     AND ea.canvas_course_id = v_attempt.canvas_course_id
     AND ea.canvas_assignment_id = v_attempt.canvas_assignment_id
    JOIN public.canvas_assessment_courses ac
      ON ac.scope = ae.scope
     AND ac.canvas_course_id = v_attempt.canvas_course_id
     AND ac.is_enabled = TRUE
    JOIN public.canvas_assessment_assignments aa
      ON aa.scope = ae.scope
     AND aa.canvas_course_id = v_attempt.canvas_course_id
     AND aa.canvas_assignment_id = v_attempt.canvas_assignment_id
     AND aa.is_assessment = TRUE
    WHERE e.id = p_examiner_id
      AND e.is_active = TRUE
      AND f.is_active = TRUE
      AND f.staff_type = 'teaching'
      AND LOWER(BTRIM(e.email)) = LOWER(BTRIM(p_requested_by))
  ) THEN
    RAISE EXCEPTION
      'Examiner is not active or is not authorized to publish this assessment item.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_review
  FROM public.canvas_examiner_reviews
  WHERE id = p_review_id
    AND submission_attempt_id = p_submission_attempt_id
    AND status = 'approved';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an approved review for this attempt can be published.'
      USING ERRCODE = '55000';
  END IF;

  SELECT id
  INTO v_latest_review_id
  FROM public.canvas_examiner_reviews
  WHERE submission_attempt_id = p_submission_attempt_id
    AND status = 'approved'
  ORDER BY approved_at DESC NULLS LAST, created_at DESC, id DESC
  LIMIT 1;

  IF v_latest_review_id IS DISTINCT FROM p_review_id THEN
    RAISE EXCEPTION
      'This approval has been superseded by a newer Examiner approval.'
      USING ERRCODE = '55000';
  END IF;

  SELECT j.*
  INTO v_job
  FROM public.canvas_grade_publish_jobs j
  JOIN public.canvas_examiner_reviews r ON r.id = j.review_id
  WHERE r.submission_attempt_id = p_submission_attempt_id
    AND j.status IN (
      'queued',
      'processing',
      'reconciliation_required'
    )
  ORDER BY j.created_at DESC, j.id DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_job.review_id <> p_review_id THEN
      RAISE EXCEPTION
        'Another Examiner review has an unresolved publication for this attempt.'
        USING ERRCODE = '55000';
    END IF;

    RETURN jsonb_build_object(
      'job', to_jsonb(v_job),
      'created', FALSE
    );
  END IF;

  SELECT *
  INTO v_job
  FROM public.canvas_grade_publish_jobs
  WHERE review_id = p_review_id
    AND status = 'published'
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'job', to_jsonb(v_job),
      'created', FALSE
    );
  END IF;

  INSERT INTO public.canvas_grade_publish_jobs (
    review_id,
    status,
    requested_by,
    attempts,
    locked_at,
    locked_by
  )
  VALUES (
    p_review_id,
    'processing',
    p_requested_by,
    1,
    NOW(),
    p_locked_by
  )
  RETURNING * INTO v_job;

  RETURN jsonb_build_object(
    'job', to_jsonb(v_job),
    'created', TRUE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.begin_canvas_grade_publish(
  UUID, UUID, UUID, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.begin_canvas_grade_publish(
  UUID, UUID, UUID, TEXT, TEXT
) TO service_role;

COMMIT;
