-- Atomically update Canvas assessment configuration and its audit record.
-- All writes are performed through service-role-only RPCs.

BEGIN;

CREATE OR REPLACE FUNCTION public.set_canvas_assessment_course(
  p_scope TEXT,
  p_canvas_course_id BIGINT,
  p_is_enabled BOOLEAN,
  p_actor_email TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_locked_course_id BIGINT;
  v_old_enabled BOOLEAN;
  v_had_previous BOOLEAN;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_scope IS NULL OR p_scope NOT IN ('canvas_bachelor', 'canvas_masters')
     OR p_canvas_course_id IS NULL OR p_canvas_course_id <= 0
     OR p_is_enabled IS NULL
     OR p_actor_email IS NULL OR pg_catalog.btrim(p_actor_email) = '' THEN
    RAISE EXCEPTION 'Invalid Canvas assessment course configuration'
      USING ERRCODE = '22023';
  END IF;

  IF p_scope = 'canvas_bachelor'
     AND p_canvas_course_id IN (201, 328, 385, 421, 427, 432, 434, 443, 447, 548) THEN
    RAISE EXCEPTION 'This existing Canvas Masters course is reserved for the Masters assessment scope'
      USING ERRCODE = '23514';
  END IF;

  -- Serialize course and assignment configuration changes for this course.
  SELECT c.canvas_course_id INTO v_locked_course_id
  FROM public.canvas_courses AS c
  WHERE c.canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Discover/sync this Canvas course before selecting it'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT ac.is_enabled INTO v_old_enabled
  FROM public.canvas_assessment_courses AS ac
  WHERE ac.scope = p_scope
    AND ac.canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  v_had_previous := FOUND;

  INSERT INTO public.canvas_assessment_courses (
    scope, canvas_course_id, is_enabled, selected_by, selected_at, updated_at
  ) VALUES (
    p_scope, p_canvas_course_id, p_is_enabled, pg_catalog.btrim(p_actor_email),
    pg_catalog.now(), pg_catalog.now()
  )
  ON CONFLICT (scope, canvas_course_id) DO UPDATE SET
    is_enabled = EXCLUDED.is_enabled,
    selected_by = EXCLUDED.selected_by,
    selected_at = EXCLUDED.selected_at,
    updated_at = EXCLUDED.updated_at;

  INSERT INTO public.canvas_assessment_config_audit (
    scope, canvas_course_id, actor_email, action, old_value, new_value
  ) VALUES (
    p_scope,
    p_canvas_course_id,
    pg_catalog.btrim(p_actor_email),
    CASE WHEN p_is_enabled THEN 'course_enabled' ELSE 'course_disabled' END,
    CASE WHEN v_had_previous
      THEN pg_catalog.jsonb_build_object('is_enabled', v_old_enabled)
      ELSE NULL
    END,
    pg_catalog.jsonb_build_object('is_enabled', p_is_enabled)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_canvas_assessment_assignment(
  p_scope TEXT,
  p_canvas_course_id BIGINT,
  p_canvas_assignment_id BIGINT,
  p_is_assessment BOOLEAN,
  p_actor_email TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_locked_course_id BIGINT;
  v_course_enabled BOOLEAN;
  v_old_selected BOOLEAN;
  v_had_previous BOOLEAN;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_scope IS NULL OR p_scope NOT IN ('canvas_bachelor', 'canvas_masters')
     OR p_canvas_course_id IS NULL OR p_canvas_course_id <= 0
     OR p_canvas_assignment_id IS NULL OR p_canvas_assignment_id <= 0
     OR p_is_assessment IS NULL
     OR p_actor_email IS NULL OR pg_catalog.btrim(p_actor_email) = '' THEN
    RAISE EXCEPTION 'Invalid Canvas assessment assignment configuration'
      USING ERRCODE = '22023';
  END IF;

  IF p_scope = 'canvas_bachelor'
     AND p_canvas_course_id IN (201, 328, 385, 421, 427, 432, 434, 443, 447, 548) THEN
    RAISE EXCEPTION 'This existing Canvas Masters course is reserved for the Masters assessment scope'
      USING ERRCODE = '23514';
  END IF;

  -- The same parent-row lock is used by the course RPC.
  SELECT c.canvas_course_id INTO v_locked_course_id
  FROM public.canvas_courses AS c
  WHERE c.canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canvas course was not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT ac.is_enabled INTO v_course_enabled
  FROM public.canvas_assessment_courses AS ac
  WHERE ac.scope = p_scope
    AND ac.canvas_course_id = p_canvas_course_id
  FOR UPDATE;

  IF NOT FOUND OR v_course_enabled IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Enable the course in this assessment scope first'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.canvas_assignments AS a
    WHERE a.canvas_course_id = p_canvas_course_id
      AND a.canvas_assignment_id = p_canvas_assignment_id
  ) THEN
    RAISE EXCEPTION 'Sync the course assignments before configuring assessment selection'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT aa.is_assessment INTO v_old_selected
  FROM public.canvas_assessment_assignments AS aa
  WHERE aa.scope = p_scope
    AND aa.canvas_course_id = p_canvas_course_id
    AND aa.canvas_assignment_id = p_canvas_assignment_id
  FOR UPDATE;

  v_had_previous := FOUND;

  INSERT INTO public.canvas_assessment_assignments (
    scope, canvas_course_id, canvas_assignment_id, is_assessment,
    selected_by, selected_at, updated_at
  ) VALUES (
    p_scope, p_canvas_course_id, p_canvas_assignment_id, p_is_assessment,
    pg_catalog.btrim(p_actor_email), pg_catalog.now(), pg_catalog.now()
  )
  ON CONFLICT (scope, canvas_course_id, canvas_assignment_id) DO UPDATE SET
    is_assessment = EXCLUDED.is_assessment,
    selected_by = EXCLUDED.selected_by,
    selected_at = EXCLUDED.selected_at,
    updated_at = EXCLUDED.updated_at;

  INSERT INTO public.canvas_assessment_config_audit (
    scope, canvas_course_id, canvas_assignment_id,
    actor_email, action, old_value, new_value
  ) VALUES (
    p_scope,
    p_canvas_course_id,
    p_canvas_assignment_id,
    pg_catalog.btrim(p_actor_email),
    CASE WHEN p_is_assessment THEN 'assignment_enabled' ELSE 'assignment_disabled' END,
    CASE WHEN v_had_previous
      THEN pg_catalog.jsonb_build_object('is_assessment', v_old_selected)
      ELSE NULL
    END,
    pg_catalog.jsonb_build_object('is_assessment', p_is_assessment)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_canvas_assessment_course(TEXT, BIGINT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canvas_assessment_course(TEXT, BIGINT, BOOLEAN, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.set_canvas_assessment_assignment(TEXT, BIGINT, BIGINT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canvas_assessment_assignment(TEXT, BIGINT, BIGINT, BOOLEAN, TEXT)
  TO service_role;

COMMIT;
