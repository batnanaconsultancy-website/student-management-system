-- Transactional administration of individual Canvas Examiner allocations.
-- Examiner identity is shared with Final Project; never replace or delete it.
-- This migration is intentionally not applied automatically.

BEGIN;

-- ============================================================
-- 1. Resolve Faculty identity and add/remove an Examiner scope.
-- ============================================================

CREATE OR REPLACE FUNCTION public.set_canvas_assessment_examiner_scope(
  p_faculty_id UUID,
  p_scope TEXT,
  p_assigned BOOLEAN,
  p_actor_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_faculty public.faculty%ROWTYPE;
  v_examiner public.examiners%ROWTYPE;
  v_examiner_count INTEGER;
  v_scope_count INTEGER;
  v_normalized_email TEXT;
  v_faculty_match_count INTEGER;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_faculty_id IS NULL
     OR p_scope IS NULL
     OR p_scope NOT IN ('canvas_bachelor', 'canvas_masters')
     OR p_assigned IS NULL
     OR NULLIF(pg_catalog.btrim(p_actor_email), '') IS NULL THEN
    RAISE EXCEPTION 'Invalid Examiner scope allocation request'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_faculty
  FROM public.faculty
  WHERE id = p_faculty_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty record was not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_assigned
     AND (v_faculty.is_active IS DISTINCT FROM TRUE
          OR v_faculty.staff_type IS DISTINCT FROM 'teaching') THEN
    RAISE EXCEPTION 'Only active teaching Faculty can be assigned as Canvas Examiners'
      USING ERRCODE = '42501';
  END IF;

  v_normalized_email := pg_catalog.lower(pg_catalog.btrim(v_faculty.email));

  IF v_normalized_email IS NULL OR v_normalized_email = '' THEN
    RAISE EXCEPTION 'Faculty email is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*)
  INTO v_faculty_match_count
  FROM public.faculty f
  WHERE pg_catalog.lower(pg_catalog.btrim(f.email)) = v_normalized_email;

  IF v_faculty_match_count <> 1 THEN
    RAISE EXCEPTION 'Multiple Faculty records share this normalized email; resolve the duplicate records before continuing'
      USING ERRCODE = '23505';
  END IF;

  -- Serialize Examiner resolution for this canonical Faculty email.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_normalized_email, 0)
  );

  SELECT count(*)
  INTO v_examiner_count
  FROM public.examiners e
  WHERE pg_catalog.lower(pg_catalog.btrim(e.email)) = v_normalized_email;

  IF v_examiner_count > 1 THEN
    RAISE EXCEPTION 'Multiple Examiner records match this Faculty email; resolve the duplicate records before continuing'
      USING ERRCODE = '23505';
  END IF;

  IF v_examiner_count = 1 THEN
    SELECT *
    INTO v_examiner
    FROM public.examiners e
    WHERE pg_catalog.lower(pg_catalog.btrim(e.email)) = v_normalized_email
    LIMIT 1;

    IF p_assigned AND v_examiner.is_active IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'An inactive Examiner record already exists. Reactivation is not automatic.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF p_assigned THEN
    INSERT INTO public.examiners (email, name, is_active)
    VALUES (v_normalized_email, pg_catalog.btrim(v_faculty.name), TRUE)
    RETURNING * INTO v_examiner;

    INSERT INTO public.canvas_assessment_examiner_audit (
      actor_email, examiner_id, action, scope, old_value, new_value
    )
    VALUES (
      pg_catalog.btrim(p_actor_email),
      v_examiner.id,
      'examiner_created',
      p_scope,
      NULL,
      pg_catalog.jsonb_build_object(
        'faculty_id', v_faculty.id,
        'email', v_normalized_email,
        'name', v_faculty.name
      )
    );
  ELSE
    -- Nothing to remove if no Examiner identity exists.
    RETURN pg_catalog.jsonb_build_object(
      'examinerId', NULL,
      'scope', p_scope,
      'assigned', FALSE,
      'changed', FALSE
    );
  END IF;

  IF p_assigned THEN
    INSERT INTO public.canvas_assessment_examiners (
      examiner_id, scope, assigned_by
    )
    VALUES (
      v_examiner.id, p_scope, pg_catalog.btrim(p_actor_email)
    )
    ON CONFLICT (examiner_id, scope) DO NOTHING;

    GET DIAGNOSTICS v_scope_count = ROW_COUNT;

    IF v_scope_count > 0 THEN
      IF v_examiner_count = 1 THEN
        INSERT INTO public.canvas_assessment_examiner_audit (
          actor_email, examiner_id, action, scope, old_value, new_value
        )
        VALUES (
          pg_catalog.btrim(p_actor_email),
          v_examiner.id,
          'examiner_reused',
          p_scope,
          NULL,
          pg_catalog.jsonb_build_object(
            'faculty_id', v_faculty.id,
            'email', v_normalized_email,
            'name', v_faculty.name
          )
        );
      END IF;

      INSERT INTO public.canvas_assessment_examiner_audit (
        actor_email, examiner_id, action, scope, old_value, new_value
      )
      VALUES (
        pg_catalog.btrim(p_actor_email),
        v_examiner.id,
        'scope_added',
        p_scope,
        NULL,
        pg_catalog.jsonb_build_object('assigned', TRUE)
      );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'examinerId', v_examiner.id,
      'scope', p_scope,
      'assigned', TRUE,
      'changed', v_scope_count > 0,
      'examinerCreated', v_examiner_count = 0
    );
  END IF;

  -- Lock affected Canvas courses in a stable order before recording
  -- descendants and allowing the scope FK to cascade their deletion.
  PERFORM c.canvas_course_id
  FROM public.canvas_courses c
  INNER JOIN public.canvas_assessment_examiner_courses ec
    ON ec.canvas_course_id = c.canvas_course_id
  WHERE ec.examiner_id = v_examiner.id
    AND ec.scope = p_scope
  ORDER BY c.canvas_course_id
  FOR UPDATE OF c;

  -- Record descendants before the scope FK cascades delete them.
  INSERT INTO public.canvas_assessment_examiner_audit (
    actor_email, examiner_id, action, scope,
    canvas_course_id, canvas_assignment_id, old_value
  )
  SELECT
    pg_catalog.btrim(p_actor_email),
    ea.examiner_id,
    'assignment_removed',
    ea.scope,
    ea.canvas_course_id,
    ea.canvas_assignment_id,
    pg_catalog.jsonb_build_object(
      'assigned_by', ea.assigned_by,
      'assigned_at', ea.assigned_at,
      'reason', 'examiner_scope_removed'
    )
  FROM public.canvas_assessment_examiner_assignments ea
  WHERE ea.examiner_id = v_examiner.id
    AND ea.scope = p_scope;

  INSERT INTO public.canvas_assessment_examiner_audit (
    actor_email, examiner_id, action, scope,
    canvas_course_id, old_value
  )
  SELECT
    pg_catalog.btrim(p_actor_email),
    ec.examiner_id,
    'course_removed',
    ec.scope,
    ec.canvas_course_id,
    pg_catalog.jsonb_build_object(
      'assigned_by', ec.assigned_by,
      'assigned_at', ec.assigned_at,
      'reason', 'examiner_scope_removed'
    )
  FROM public.canvas_assessment_examiner_courses ec
  WHERE ec.examiner_id = v_examiner.id
    AND ec.scope = p_scope;

  DELETE FROM public.canvas_assessment_examiners
  WHERE examiner_id = v_examiner.id
    AND scope = p_scope;

  GET DIAGNOSTICS v_scope_count = ROW_COUNT;

  IF v_scope_count > 0 THEN
    INSERT INTO public.canvas_assessment_examiner_audit (
      actor_email, examiner_id, action, scope, old_value, new_value
    )
    VALUES (
      pg_catalog.btrim(p_actor_email),
      v_examiner.id,
      'scope_removed',
      p_scope,
      pg_catalog.jsonb_build_object('assigned', TRUE),
      pg_catalog.jsonb_build_object('assigned', FALSE)
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'examinerId', v_examiner.id,
    'scope', p_scope,
    'assigned', FALSE,
    'changed', v_scope_count > 0
  );
END;
$function$;


-- ============================================================
-- 2. Add/remove an individual course allocation.
-- ============================================================

CREATE OR REPLACE FUNCTION public.set_canvas_assessment_examiner_course(
  p_examiner_id UUID,
  p_scope TEXT,
  p_canvas_course_id BIGINT,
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
  v_examiner_active BOOLEAN;
  v_faculty_active BOOLEAN;
  v_faculty_type TEXT;
  v_faculty_match_count INTEGER;
  v_scope_exists BOOLEAN;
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
     OR p_assigned IS NULL
     OR NULLIF(pg_catalog.btrim(p_actor_email), '') IS NULL THEN
    RAISE EXCEPTION 'Invalid Examiner course allocation request'
      USING ERRCODE = '22023';
  END IF;

  -- Use the same parent-row lock as global course/assignment configuration.
  SELECT c.canvas_course_id
  INTO v_locked_course_id
  FROM public.canvas_courses c
  WHERE c.canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  IF NOT FOUND AND p_assigned THEN
    RAISE EXCEPTION 'Sync the Canvas course before assigning it to an Examiner'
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
    RAISE EXCEPTION 'Only active Examiners linked to active teaching Faculty can receive course allocations'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.canvas_assessment_examiners ae
    WHERE ae.examiner_id = p_examiner_id
      AND ae.scope = p_scope
  )
  INTO v_scope_exists;

  IF NOT v_scope_exists THEN
    RAISE EXCEPTION 'Assign the Examiner to this assessment scope first'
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
      RAISE EXCEPTION 'Enable this course globally in the assessment scope before assigning it to an Examiner'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.canvas_assessment_examiner_courses (
      examiner_id, scope, canvas_course_id, assigned_by
    )
    VALUES (
      p_examiner_id, p_scope, p_canvas_course_id,
      pg_catalog.btrim(p_actor_email)
    )
    ON CONFLICT (examiner_id, scope, canvas_course_id) DO NOTHING;

    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed > 0 THEN
      INSERT INTO public.canvas_assessment_examiner_audit (
        actor_email, examiner_id, action, scope,
        canvas_course_id, old_value, new_value
      )
      VALUES (
        pg_catalog.btrim(p_actor_email),
        p_examiner_id,
        'course_added',
        p_scope,
        p_canvas_course_id,
        NULL,
        pg_catalog.jsonb_build_object('assigned', TRUE)
      );
    END IF;
  ELSE
    -- Preserve history for assignment grants before deleting the course row.
    INSERT INTO public.canvas_assessment_examiner_audit (
      actor_email, examiner_id, action, scope,
      canvas_course_id, canvas_assignment_id, old_value
    )
    SELECT
      pg_catalog.btrim(p_actor_email),
      ea.examiner_id,
      'assignment_removed',
      ea.scope,
      ea.canvas_course_id,
      ea.canvas_assignment_id,
      pg_catalog.jsonb_build_object(
        'assigned_by', ea.assigned_by,
        'assigned_at', ea.assigned_at,
        'reason', 'examiner_course_removed'
      )
    FROM public.canvas_assessment_examiner_assignments ea
    WHERE ea.examiner_id = p_examiner_id
      AND ea.scope = p_scope
      AND ea.canvas_course_id = p_canvas_course_id;

    DELETE FROM public.canvas_assessment_examiner_courses
    WHERE examiner_id = p_examiner_id
      AND scope = p_scope
      AND canvas_course_id = p_canvas_course_id;

    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed > 0 THEN
      INSERT INTO public.canvas_assessment_examiner_audit (
        actor_email, examiner_id, action, scope,
        canvas_course_id, old_value, new_value
      )
      VALUES (
        pg_catalog.btrim(p_actor_email),
        p_examiner_id,
        'course_removed',
        p_scope,
        p_canvas_course_id,
        pg_catalog.jsonb_build_object('assigned', TRUE),
        pg_catalog.jsonb_build_object('assigned', FALSE)
      );
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'examinerId', p_examiner_id,
    'scope', p_scope,
    'canvasCourseId', p_canvas_course_id,
    'assigned', p_assigned,
    'changed', v_changed > 0
  );
END;
$function$;


-- ============================================================
-- 3. Add/remove an exact individual assignment allocation.
-- ============================================================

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
        pg_catalog.jsonb_build_object('assigned', TRUE),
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


-- ============================================================
-- Restrict all allocation mutations to the service role.
-- ============================================================

REVOKE ALL ON FUNCTION public.set_canvas_assessment_examiner_scope(
  UUID, TEXT, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canvas_assessment_examiner_scope(
  UUID, TEXT, BOOLEAN, TEXT
) TO service_role;

REVOKE ALL ON FUNCTION public.set_canvas_assessment_examiner_course(
  UUID, TEXT, BIGINT, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canvas_assessment_examiner_course(
  UUID, TEXT, BIGINT, BOOLEAN, TEXT
) TO service_role;

REVOKE ALL ON FUNCTION public.set_canvas_assessment_examiner_assignment(
  UUID, TEXT, BIGINT, BIGINT, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canvas_assessment_examiner_assignment(
  UUID, TEXT, BIGINT, BIGINT, BOOLEAN, TEXT
) TO service_role;

COMMIT;
