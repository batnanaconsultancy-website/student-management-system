BEGIN;

ALTER TABLE public.canvas_examiner_reviews
  ADD COLUMN IF NOT EXISTS criterion_reviews JSONB;

-- Replace the old seven-argument RPC so PostgREST has one unambiguous
-- function signature. The new function remains service_role-only.
DROP FUNCTION IF EXISTS public.create_canvas_examiner_review(
  UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT
);

CREATE FUNCTION public.create_canvas_examiner_review(
  p_grading_result_id UUID,
  p_submission_attempt_id UUID,
  p_examiner_id UUID,
  p_status TEXT,
  p_review_score NUMERIC,
  p_review_grade TEXT,
  p_examiner_feedback TEXT,
  p_criterion_reviews JSONB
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
  v_maximum NUMERIC;
  v_effective_score NUMERIC := p_review_score;
  v_source_item JSONB;
  v_examiner_item JSONB;
  v_saved_criteria JSONB := '[]'::JSONB;
  v_source_count INTEGER := 0;
  v_submitted_count INTEGER := 0;
  v_distinct_count INTEGER := 0;
  v_criterion_score NUMERIC;
  v_criterion_max NUMERIC;
  v_criterion_total NUMERIC := 0;
  v_criterion_feedback TEXT;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('draft', 'approved') THEN
    RAISE EXCEPTION 'Invalid Examiner review status.'
      USING ERRCODE = '22023';
  END IF;

  IF p_review_score IS NOT NULL
     AND (p_review_score < 0 OR p_review_score::TEXT IN ('NaN', 'Infinity', '-Infinity')) THEN
    RAISE EXCEPTION 'Review score must be a finite non-negative number.'
      USING ERRCODE = '22023';
  END IF;

  IF p_criterion_reviews IS NOT NULL
     AND jsonb_typeof(p_criterion_reviews) <> 'array' THEN
    RAISE EXCEPTION 'Criterion reviews must be a JSON array.'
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

  v_source_count := jsonb_array_length(
    CASE
      WHEN jsonb_typeof(v_result.criterion_feedback) = 'array'
        THEN v_result.criterion_feedback
      ELSE '[]'::JSONB
    END
  );

  IF v_source_count > 0 THEN
    IF p_criterion_reviews IS NULL THEN
      RAISE EXCEPTION 'Examiner must review every assessment criterion.'
        USING ERRCODE = '22023';
    END IF;

    SELECT COUNT(*), COUNT(DISTINCT value->>'criterion_id')
    INTO v_submitted_count, v_distinct_count
    FROM jsonb_array_elements(p_criterion_reviews);

    IF v_submitted_count <> v_source_count
       OR v_distinct_count <> v_source_count
       OR EXISTS (
         SELECT 1
         FROM jsonb_array_elements(p_criterion_reviews) AS submitted(value)
         WHERE NULLIF(BTRIM(submitted.value->>'criterion_id'), '') IS NULL
       ) THEN
      RAISE EXCEPTION 'Score every criterion exactly once.'
        USING ERRCODE = '22023';
    END IF;

    FOR v_source_item IN
      SELECT value
      FROM jsonb_array_elements(v_result.criterion_feedback)
    LOOP
      SELECT value
      INTO v_examiner_item
      FROM jsonb_array_elements(p_criterion_reviews)
      WHERE value->>'criterion_id' = v_source_item->>'criterion_id'
      LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'An assessment criterion is missing from the Examiner review.'
          USING ERRCODE = '22023';
      END IF;

      BEGIN
        v_criterion_score := (v_examiner_item->>'score')::NUMERIC;
        v_criterion_max := (v_source_item->>'max_score')::NUMERIC;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Criterion scores must be numeric.'
          USING ERRCODE = '22023';
      END;

      IF v_criterion_score IS NULL
         OR v_criterion_max IS NULL
         OR v_criterion_score::TEXT IN ('NaN', 'Infinity', '-Infinity')
         OR v_criterion_max::TEXT IN ('NaN', 'Infinity', '-Infinity')
         OR v_criterion_score < 0
         OR v_criterion_max < 0
         OR v_criterion_score > v_criterion_max THEN
        RAISE EXCEPTION 'A criterion score is outside its permitted range.'
          USING ERRCODE = '22023';
      END IF;

      v_criterion_feedback := COALESCE(v_examiner_item->>'feedback', '');

      IF LENGTH(v_criterion_feedback) > 10000 THEN
        RAISE EXCEPTION 'Criterion feedback cannot exceed 10000 characters.'
          USING ERRCODE = '22023';
      END IF;

      v_criterion_total := v_criterion_total + v_criterion_score;

      -- Preserve the original AI score and feedback, while recording the
      -- Examiner's score and feedback as the authoritative review values.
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

    v_effective_score := v_criterion_total;

    IF p_review_score IS NOT NULL
       AND ABS(p_review_score - v_effective_score) > 0.0001 THEN
      RAISE EXCEPTION 'Overall score must equal the sum of the criterion scores.'
        USING ERRCODE = '22023';
    END IF;
  ELSIF p_criterion_reviews IS NOT NULL
        AND jsonb_array_length(p_criterion_reviews) > 0 THEN
    RAISE EXCEPTION 'The AI result has no criteria to review.'
      USING ERRCODE = '22023';
  END IF;

  IF v_effective_score IS NOT NULL THEN
    IF v_effective_score < 0
       OR v_effective_score::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
      RAISE EXCEPTION 'Review score must be a finite non-negative number.'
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
  END IF;

  IF p_status = 'approved'
     AND v_effective_score IS NULL
     AND NULLIF(BTRIM(p_review_grade), '') IS NULL THEN
    RAISE EXCEPTION 'An approved review requires a score or grade.'
      USING ERRCODE = '22023';
  END IF;

  IF p_status = 'approved' AND EXISTS (
    SELECT 1
    FROM public.canvas_grade_publish_jobs j
    JOIN public.canvas_examiner_reviews r ON r.id = j.review_id
    WHERE r.submission_attempt_id = p_submission_attempt_id
      AND j.status IN ('queued', 'processing', 'reconciliation_required')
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
    approved_at,
    criterion_reviews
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
    CASE WHEN p_status = 'approved' THEN NOW() ELSE NULL END,
    CASE WHEN v_source_count > 0 THEN v_saved_criteria ELSE NULL END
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

NOTIFY pgrst, 'reload schema';

COMMIT;
