-- Atomically allocate all globally enabled assessments in one course.
BEGIN;

CREATE OR REPLACE FUNCTION public.bulk_set_canvas_assessment_examiner_assignments(
  p_examiner_id UUID,
  p_scope TEXT,
  p_canvas_course_id BIGINT,
  p_actor_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_examiner_active BOOLEAN;
  v_faculty_active BOOLEAN;
  v_faculty_type TEXT;
  v_faculty_match_count INTEGER;
  v_course_enabled BOOLEAN;
  v_selected_count INTEGER;
  v_synced_count INTEGER;
  v_inserted_count INTEGER;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role is required' USING ERRCODE = '42501';
  END IF;

  IF p_examiner_id IS NULL
     OR p_scope IS NULL
     OR p_scope NOT IN ('canvas_bachelor', 'canvas_masters')
     OR p_canvas_course_id IS NULL OR p_canvas_course_id <= 0
     OR NULLIF(pg_catalog.btrim(p_actor_email), '') IS NULL THEN
    RAISE EXCEPTION 'Invalid bulk Examiner assignment request' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.canvas_courses
  WHERE canvas_course_id = p_canvas_course_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sync the Canvas course before allocating assessments' USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*) INTO v_faculty_match_count
  FROM public.examiners e
  JOIN public.faculty f
    ON pg_catalog.lower(pg_catalog.btrim(f.email)) =
       pg_catalog.lower(pg_catalog.btrim(e.email))
  WHERE e.id = p_examiner_id;

  IF v_faculty_match_count > 1 THEN
    RAISE EXCEPTION 'Multiple Faculty records match this Examiner email; resolve duplicate records first'
      USING ERRCODE = '23505';
  END IF;

  SELECT e.is_active, f.is_active, f.staff_type
  INTO v_examiner_active, v_faculty_active, v_faculty_type
  FROM public.examiners e
  LEFT JOIN public.faculty f
    ON pg_catalog.lower(pg_catalog.btrim(f.email)) =
       pg_catalog.lower(pg_catalog.btrim(e.email))
  WHERE e.id = p_examiner_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examiner was not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_examiner_active IS DISTINCT FROM TRUE
     OR v_faculty_active IS DISTINCT FROM TRUE
     OR v_faculty_type IS DISTINCT FROM 'teaching' THEN
    RAISE EXCEPTION 'Only active Examiners linked to active teaching Faculty can receive assignment allocations'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.canvas_assessment_examiners
    WHERE examiner_id = p_examiner_id AND scope = p_scope
  ) THEN
    RAISE EXCEPTION 'The Examiner is not assigned to this assessment scope'
      USING ERRCODE = '23514';
  END IF;

  SELECT is_enabled INTO v_course_enabled
  FROM public.canvas_assessment_courses
  WHERE scope = p_scope AND canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  IF NOT FOUND OR v_course_enabled IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'The course must be globally enabled before allocating assessments'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.canvas_assessment_examiner_courses
    WHERE examiner_id = p_examiner_id
      AND scope = p_scope
      AND canvas_course_id = p_canvas_course_id
  ) THEN
    RAISE EXCEPTION 'Assign the Examiner to this course before allocating assessments'
      USING ERRCODE = '23514';
  END IF;

  PERFORM 1
  FROM public.canvas_assessment_assignments
  WHERE scope = p_scope
    AND canvas_course_id = p_canvas_course_id
    AND is_assessment = TRUE
  FOR UPDATE;

  SELECT count(*) INTO v_selected_count
  FROM public.canvas_assessment_assignments
  WHERE scope = p_scope
    AND canvas_course_id = p_canvas_course_id
    AND is_assessment = TRUE;

  IF v_selected_count = 0 THEN
    RAISE EXCEPTION 'There are no globally selected assessments in this course'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*) INTO v_synced_count
  FROM public.canvas_assessment_assignments aa
  JOIN public.canvas_assignments a
    ON a.canvas_course_id = aa.canvas_course_id
   AND a.canvas_assignment_id = aa.canvas_assignment_id
  WHERE aa.scope = p_scope
    AND aa.canvas_course_id = p_canvas_course_id
    AND aa.is_assessment = TRUE;

  IF v_synced_count <> v_selected_count THEN
    RAISE EXCEPTION 'One or more globally selected assessments have not been synced from Canvas'
      USING ERRCODE = 'P0002';
  END IF;

  WITH inserted AS (
    INSERT INTO public.canvas_assessment_examiner_assignments (
      examiner_id, scope, canvas_course_id, canvas_assignment_id, assigned_by
    )
    SELECT p_examiner_id, p_scope, p_canvas_course_id,
           aa.canvas_assignment_id, pg_catalog.btrim(p_actor_email)
    FROM public.canvas_assessment_assignments aa
    WHERE aa.scope = p_scope
      AND aa.canvas_course_id = p_canvas_course_id
      AND aa.is_assessment = TRUE
    ON CONFLICT (examiner_id, scope, canvas_course_id, canvas_assignment_id)
      DO NOTHING
    RETURNING canvas_assignment_id, assigned_by, assigned_at
  ), audited AS (
    INSERT INTO public.canvas_assessment_examiner_audit (
      actor_email, examiner_id, action, scope, canvas_course_id,
      canvas_assignment_id, old_value, new_value
    )
    SELECT pg_catalog.btrim(p_actor_email), p_examiner_id,
           'assignment_added', p_scope, p_canvas_course_id,
           i.canvas_assignment_id, NULL,
           pg_catalog.jsonb_build_object(
             'assigned', TRUE,
             'assigned_by', i.assigned_by,
             'assigned_at', i.assigned_at
           )
    FROM inserted i
    RETURNING id
  )
  SELECT count(*) INTO v_inserted_count FROM inserted;

  RETURN pg_catalog.jsonb_build_object(
    'examinerId', p_examiner_id,
    'scope', p_scope,
    'canvasCourseId', p_canvas_course_id,
    'selectedAssessments', v_selected_count,
    'newAllocations', v_inserted_count,
    'alreadyAllocated', v_selected_count - v_inserted_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bulk_set_canvas_assessment_examiner_assignments(UUID, TEXT, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_set_canvas_assessment_examiner_assignments(UUID, TEXT, BIGINT, TEXT)
  TO service_role;

COMMIT;
