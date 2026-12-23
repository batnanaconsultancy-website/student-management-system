-- Preserve original assignment allocation metadata on direct removal.
-- Replaces only the assignment allocation RPC; existing validation and grants remain.
BEGIN;

CREATE OR REPLACE FUNCTION public.set_canvas_assessment_examiner_assignment(
  p_examiner_id UUID,
  p_scope TEXT,
  p_canvas_course_id BIGINT,
  p_canvas_assignment_id BIGINT,
  p_assigned BOOLEAN,
  p_actor_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_locked_course_id BIGINT;
  v_course_enabled BOOLEAN;
  v_assignment_selected BOOLEAN;
  v_examiner_active BOOLEAN;
  v_faculty_active BOOLEAN;
  v_faculty_type TEXT;
  v_faculty_match_count INTEGER;
  v_course_allocation_exists BOOLEAN;
  v_existing_allocation RECORD;
  v_changed INTEGER;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_examiner_id IS NULL
     OR p_scope IS NULL
     OR p_scope NOT IN ('canvas_bachelor', 'canvas_masters')
     OR p_canvas_course_id IS NULL OR p_canvas_course_id <= 0
     OR p_canvas_assignment_id IS NULL OR p_canvas_assignment_id <= 0
     OR p_assigned IS NULL
     OR NULLIF(pg_catalog.btrim(p_actor_email), '') IS NULL THEN
    RAISE EXCEPTION 'Invalid Examiner assignment allocation request'
      USING ERRCODE = '22023';
  END IF;

  -- Share the parent course lock with both global configuration RPCs.
  SELECT c.canvas_course_id
  INTO v_locked_course_id
  FROM public.canvas_courses c
  WHERE c.canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  IF NOT FOUND AND p_assigned THEN
    RAISE EXCEPTION 'Sync the Canvas course before assigning an assessment'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*)
  INTO v_faculty_match_count
  FROM public.examiners e
  JOIN public.faculty f
    ON pg_catalog.lower(pg_catalog.btrim(f.email))
     = pg_catalog.lower(pg_catalog.btrim(e.email))
  WHERE e.id = p_examiner_id;

  IF p_assigned AND v_faculty_match_count > 1 THEN
    RAISE EXCEPTION 'Multiple Faculty records match this Examiner email; resolve the duplicate records before continuing'
      USING ERRCODE = '23505';
  END IF;

  SELECT e.is_active, f.is_active, f.staff_type
  INTO v_examiner_active, v_faculty_active, v_faculty_type
  FROM public.examiners e
  LEFT JOIN public.faculty f
    ON pg_catalog.lower(pg_catalog.btrim(f.email))
     = pg_catalog.lower(pg_catalog.btrim(e.email))
  WHERE e.id = p_examiner_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examiner was not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_assigned
     AND (v_examiner_active IS DISTINCT FROM TRUE
          OR v_faculty_active IS DISTINCT FROM TRUE
          OR v_faculty_type IS DISTINCT FROM 'teaching') THEN
    RAISE EXCEPTION 'Only active Examiners linked to active teaching Faculty can receive assignment allocations'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.canvas_assessment_examiner_courses ec
    WHERE ec.examiner_id = p_examiner_id
      AND ec.scope = p_scope
      AND ec.canvas_course_id = p_canvas_course_id
  )
  INTO v_course_allocation_exists;

  IF p_assigned AND NOT v_course_allocation_exists THEN
    RAISE EXCEPTION 'Assign the Examiner to this course before assigning individual assessments'
      USING ERRCODE = '23514';
  END IF;

  IF p_assigned THEN
    SELECT ac.is_enabled
    INTO v_course_enabled
    FROM public.canvas_assessment_courses ac
    WHERE ac.scope = p_scope
      AND ac.canvas_course_id = p_canvas_course_id
    FOR UPDATE;

    IF NOT FOUND OR v_course_enabled IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'The course must be globally enabled before assigning an assessment'
        USING ERRCODE = '23514';
    END IF;

    SELECT aa.is_assessment
    INTO v_assignment_selected
    FROM public.canvas_assessment_assignments aa
    WHERE aa.scope = p_scope
      AND aa.canvas_course_id = p_canvas_course_id
      AND aa.canvas_assignment_id = p_canvas_assignment_id
    FOR UPDATE;

    IF NOT FOUND OR v_assignment_selected IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Select this assignment globally as an assessment before allocating it to an Examiner'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.canvas_assignments a
      WHERE a.canvas_course_id = p_canvas_course_id
        AND a.canvas_assignment_id = p_canvas_assignment_id
    ) THEN
      RAISE EXCEPTION 'Sync the Canvas assignment before allocating it'
        USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.canvas_assessment_examiner_assignments (
      examiner_id, scope, canvas_course_id,
      canvas_assignment_id, assigned_by
    )
    VALUES (
      p_examiner_id, p_scope, p_canvas_course_id,
      p_canvas_assignment_id, pg_catalog.btrim(p_actor_email)
    )
    ON CONFLICT (
      examiner_id, scope, canvas_course_id, canvas_assignment_id
    ) DO NOTHING;

    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed > 0 THEN
      INSERT INTO public.canvas_assessment_examiner_audit (
        actor_email, examiner_id, action, scope,
        canvas_course_id, canvas_assignment_id, old_value, new_value
      )
      VALUES (
        pg_catalog.btrim(p_actor_email),
        p_examiner_id,
        'assignment_added',
        p_scope,
        p_canvas_course_id,
        p_canvas_assignment_id,
        NULL,
        pg_catalog.jsonb_build_object('assigned', TRUE)
      );
    END IF;
  ELSE
    SELECT ea.assigned_by, ea.assigned_at
    INTO v_existing_allocation
    FROM public.canvas_assessment_examiner_assignments ea
    WHERE ea.examiner_id = p_examiner_id
      AND ea.scope = p_scope
      AND ea.canvas_course_id = p_canvas_course_id
      AND ea.canvas_assignment_id = p_canvas_assignment_id
    FOR UPDATE;

    DELETE FROM public.canvas_assessment_examiner_assignments
    WHERE examiner_id = p_examiner_id
      AND scope = p_scope
      AND canvas_course_id = p_canvas_course_id
      AND canvas_assignment_id = p_canvas_assignment_id;

    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed > 0 THEN
      INSERT INTO public.canvas_assessment_examiner_audit (
        actor_email, examiner_id, action, scope,
        canvas_course_id, canvas_assignment_id, old_value, new_value
      )
      VALUES (
        pg_catalog.btrim(p_actor_email),
        p_examiner_id,
        'assignment_removed',
        p_scope,
        p_canvas_course_id,
        p_canvas_assignment_id,
        pg_catalog.jsonb_build_object(
          'assigned', TRUE,
          'assigned_by', v_existing_allocation.assigned_by,
          'assigned_at', v_existing_allocation.assigned_at
        ),
        pg_catalog.jsonb_build_object('assigned', FALSE)
      );
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'examinerId', p_examiner_id,
    'scope', p_scope,
    'canvasCourseId', p_canvas_course_id,
    'canvasAssignmentId', p_canvas_assignment_id,
    'assigned', p_assigned,
    'changed', v_changed > 0
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_canvas_assessment_examiner_assignment(
  UUID, TEXT, BIGINT, BIGINT, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canvas_assessment_examiner_assignment(
  UUID, TEXT, BIGINT, BIGINT, BOOLEAN, TEXT
) TO service_role;

COMMIT;
