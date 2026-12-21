-- Individual Canvas course and assignment allocations for Examiners.
-- Scope membership remains necessary, but is no longer sufficient for access.
-- This migration is intentionally not applied automatically.

BEGIN;

CREATE TABLE public.canvas_assessment_examiner_courses (
  examiner_id UUID NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('canvas_bachelor', 'canvas_masters')),
  canvas_course_id BIGINT NOT NULL,
  assigned_by TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT canvas_assessment_examiner_courses_pkey
    PRIMARY KEY (examiner_id, scope, canvas_course_id),
  CONSTRAINT canvas_assessment_examiner_courses_scope_fk
    FOREIGN KEY (examiner_id, scope)
    REFERENCES public.canvas_assessment_examiners (examiner_id, scope)
    ON DELETE CASCADE,
  CONSTRAINT canvas_assessment_examiner_courses_global_course_fk
    FOREIGN KEY (scope, canvas_course_id)
    REFERENCES public.canvas_assessment_courses (scope, canvas_course_id)
    ON DELETE CASCADE
);

CREATE INDEX idx_canvas_assessment_examiner_courses_course
  ON public.canvas_assessment_examiner_courses (scope, canvas_course_id);

CREATE TABLE public.canvas_assessment_examiner_assignments (
  examiner_id UUID NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('canvas_bachelor', 'canvas_masters')),
  canvas_course_id BIGINT NOT NULL,
  canvas_assignment_id BIGINT NOT NULL,
  assigned_by TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT canvas_assessment_examiner_assignments_pkey
    PRIMARY KEY (examiner_id, scope, canvas_course_id, canvas_assignment_id),
  CONSTRAINT canvas_assessment_examiner_assignments_examiner_course_fk
    FOREIGN KEY (examiner_id, scope, canvas_course_id)
    REFERENCES public.canvas_assessment_examiner_courses
      (examiner_id, scope, canvas_course_id)
    ON DELETE CASCADE,
  CONSTRAINT canvas_assessment_examiner_assignments_global_assignment_fk
    FOREIGN KEY (scope, canvas_course_id, canvas_assignment_id)
    REFERENCES public.canvas_assessment_assignments
      (scope, canvas_course_id, canvas_assignment_id)
    ON DELETE CASCADE
);

CREATE INDEX idx_canvas_assessment_examiner_assignments_item
  ON public.canvas_assessment_examiner_assignments
    (scope, canvas_course_id, canvas_assignment_id);

-- No cascading Examiner FK: audit history must survive allocation removal.
CREATE TABLE public.canvas_assessment_examiner_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_email TEXT NOT NULL,
  examiner_id UUID,
  action TEXT NOT NULL CHECK (action IN (
    'examiner_created', 'examiner_reused',
    'scope_added', 'scope_removed',
    'course_added', 'course_removed',
    'assignment_added', 'assignment_removed'
  )),
  scope TEXT CHECK (scope IS NULL OR scope IN ('canvas_bachelor', 'canvas_masters')),
  canvas_course_id BIGINT,
  canvas_assignment_id BIGINT,
  old_value JSONB,
  new_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_canvas_assessment_examiner_audit_created
  ON public.canvas_assessment_examiner_audit (created_at DESC);

CREATE INDEX idx_canvas_assessment_examiner_audit_examiner
  ON public.canvas_assessment_examiner_audit (examiner_id, created_at DESC);

-- Preserve the existing admin bypass and active teaching Faculty / active
-- Examiner / scope requirements. Require exact personal grants for Examiners.
CREATE OR REPLACE FUNCTION public.can_access_canvas_assessment_item(
  p_scope TEXT,
  p_course_id BIGINT,
  p_assignment_id BIGINT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT public.is_admin()
    OR (
      public.can_access_canvas_assessment_scope(p_scope)
      AND EXISTS (
        SELECT 1
        FROM public.canvas_assessment_examiner_courses ec
        JOIN public.examiners e
          ON e.id = ec.examiner_id
         AND e.is_active = TRUE
         AND LOWER(BTRIM(e.email)) = LOWER(BTRIM(auth.email()))
        JOIN public.faculty f
          ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
         AND f.is_active = TRUE
         AND f.staff_type = 'teaching'
        JOIN public.canvas_assessment_courses gc
          ON gc.scope = ec.scope
         AND gc.canvas_course_id = ec.canvas_course_id
         AND gc.is_enabled = TRUE
        WHERE ec.scope = p_scope
          AND ec.canvas_course_id = p_course_id
          AND (
            p_assignment_id IS NULL
            OR EXISTS (
              SELECT 1
              FROM public.canvas_assessment_examiner_assignments ea
              JOIN public.canvas_assessment_assignments ga
                ON ga.scope = ea.scope
               AND ga.canvas_course_id = ea.canvas_course_id
               AND ga.canvas_assignment_id = ea.canvas_assignment_id
               AND ga.is_assessment = TRUE
              WHERE ea.examiner_id = ec.examiner_id
                AND ea.scope = ec.scope
                AND ea.canvas_course_id = ec.canvas_course_id
                AND ea.canvas_assignment_id = p_assignment_id
            )
          )
      )
    );
$$;

ALTER TABLE public.canvas_assessment_examiner_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.canvas_assessment_examiner_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.canvas_assessment_examiner_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS canvas_assessment_examiner_courses_self_read
  ON public.canvas_assessment_examiner_courses;
CREATE POLICY canvas_assessment_examiner_courses_self_read
  ON public.canvas_assessment_examiner_courses
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.examiners e
      JOIN public.faculty f
        ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
       AND f.is_active = TRUE
       AND f.staff_type = 'teaching'
      WHERE e.id = examiner_id
        AND e.is_active = TRUE
        AND LOWER(BTRIM(e.email)) = LOWER(BTRIM(auth.email()))
    )
  );

DROP POLICY IF EXISTS canvas_assessment_examiner_assignments_self_read
  ON public.canvas_assessment_examiner_assignments;
CREATE POLICY canvas_assessment_examiner_assignments_self_read
  ON public.canvas_assessment_examiner_assignments
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.examiners e
      JOIN public.faculty f
        ON LOWER(BTRIM(f.email)) = LOWER(BTRIM(e.email))
       AND f.is_active = TRUE
       AND f.staff_type = 'teaching'
      WHERE e.id = examiner_id
        AND e.is_active = TRUE
        AND LOWER(BTRIM(e.email)) = LOWER(BTRIM(auth.email()))
    )
  );

DROP POLICY IF EXISTS canvas_assessment_examiner_audit_admin_read
  ON public.canvas_assessment_examiner_audit;
CREATE POLICY canvas_assessment_examiner_audit_admin_read
  ON public.canvas_assessment_examiner_audit
  FOR SELECT TO authenticated
  USING (public.is_admin());

-- A scope membership alone no longer exposes global course configuration.
DROP POLICY IF EXISTS canvas_assessment_courses_examiner_read
  ON public.canvas_assessment_courses;
CREATE POLICY canvas_assessment_courses_examiner_read
  ON public.canvas_assessment_courses
  FOR SELECT TO authenticated
  USING (
    is_enabled
    AND public.can_access_canvas_assessment_item(scope, canvas_course_id, NULL)
  );

-- An Examiner must have the exact personal assignment grant as well.
DROP POLICY IF EXISTS canvas_assessment_assignments_examiner_read
  ON public.canvas_assessment_assignments;
CREATE POLICY canvas_assessment_assignments_examiner_read
  ON public.canvas_assessment_assignments
  FOR SELECT TO authenticated
  USING (
    is_assessment
    AND public.can_access_canvas_assessment_item(
      scope, canvas_course_id, canvas_assignment_id
    )
  );

DROP POLICY IF EXISTS canvas_courses_assessment_scope_read
  ON public.canvas_courses;
CREATE POLICY canvas_courses_assessment_scope_read
  ON public.canvas_courses
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.canvas_assessment_courses c
      WHERE c.canvas_course_id = canvas_courses.canvas_course_id
        AND c.is_enabled = TRUE
        AND public.can_access_canvas_assessment_item(
          c.scope, c.canvas_course_id, NULL
        )
    )
  );

REVOKE ALL PRIVILEGES ON TABLE
  public.canvas_assessment_examiner_courses,
  public.canvas_assessment_examiner_assignments,
  public.canvas_assessment_examiner_audit
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.canvas_assessment_examiner_courses,
  public.canvas_assessment_examiner_assignments,
  public.canvas_assessment_examiner_audit
TO authenticated;

GRANT ALL PRIVILEGES ON TABLE
  public.canvas_assessment_examiner_courses,
  public.canvas_assessment_examiner_assignments,
  public.canvas_assessment_examiner_audit
TO service_role;

REVOKE ALL ON FUNCTION public.can_access_canvas_assessment_item(TEXT, BIGINT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_canvas_assessment_item(TEXT, BIGINT, BIGINT)
  TO authenticated, service_role;

COMMIT;
