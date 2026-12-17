BEGIN;

CREATE TABLE IF NOT EXISTS public.final_project_canvas_milestones (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope TEXT NOT NULL DEFAULT 'canvas_bachelor'
        CHECK (scope = 'canvas_bachelor'),
    canvas_course_id BIGINT NOT NULL CHECK (canvas_course_id > 0),
    canvas_assignment_id BIGINT NOT NULL CHECK (canvas_assignment_id > 0),
    assignment_name TEXT NOT NULL,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    selected_by TEXT NOT NULL DEFAULT 'migration',
    selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (scope, canvas_course_id, canvas_assignment_id)
);

CREATE INDEX IF NOT EXISTS idx_final_project_canvas_milestones_enabled
    ON public.final_project_canvas_milestones
       (scope, canvas_course_id, is_enabled);

ALTER TABLE public.final_project_canvas_milestones
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.final_project_canvas_milestones
    FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.final_project_canvas_milestones
    TO service_role;

INSERT INTO public.final_project_canvas_milestones (
    scope,
    canvas_course_id,
    canvas_assignment_id,
    assignment_name
)
VALUES
    ('canvas_bachelor', 446, 6708, 'Final Project Submission'),
    ('canvas_bachelor', 446, 6712, 'Project Proposal'),
    ('canvas_bachelor', 446, 6711, 'Project Plan'),
    ('canvas_bachelor', 446, 6715, 'Software Requirements Specifications'),
    ('canvas_bachelor', 446, 6714, 'Software Design Specifications')
ON CONFLICT (scope, canvas_course_id, canvas_assignment_id)
DO UPDATE SET
    assignment_name = EXCLUDED.assignment_name,
    is_enabled = TRUE,
    updated_at = NOW();

-- The cache replacement function must validate the milestone list against
-- authoritative configuration, not merely trust the application payload.
CREATE OR REPLACE FUNCTION public.replace_final_project_canvas_submissions(
    p_canvas_student_id UUID,
    p_milestones JSONB,
    p_rows JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
    IF p_canvas_student_id IS NULL
       OR jsonb_typeof(p_milestones) IS DISTINCT FROM 'array'
       OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Invalid Final Project Canvas cache replacement payload.';
    END IF;

    PERFORM 1
    FROM public.canvas_students
    WHERE id = p_canvas_student_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Canvas student record was not found.';
    END IF;

    -- Reject duplicate milestone keys before comparing the complete set.
    IF (
        SELECT COUNT(*)
        FROM jsonb_to_recordset(p_milestones) AS m(
            course_id BIGINT,
            assignment_id BIGINT
        )
    ) <> (
        SELECT COUNT(*)
        FROM (
            SELECT DISTINCT course_id, assignment_id
            FROM jsonb_to_recordset(p_milestones) AS m(
                course_id BIGINT,
                assignment_id BIGINT
            )
        ) AS unique_milestones
    ) THEN
        RAISE EXCEPTION 'Milestone list contains duplicate assignments.';
    END IF;

    -- The supplied list must exactly match the currently enabled,
    -- authoritative Final Project milestone configuration.
    IF EXISTS (
        SELECT fm.canvas_course_id, fm.canvas_assignment_id
        FROM public.final_project_canvas_milestones AS fm
        JOIN public.canvas_assessment_courses AS ac
          ON ac.scope = fm.scope
         AND ac.canvas_course_id = fm.canvas_course_id
         AND ac.is_enabled = TRUE
        WHERE fm.scope = 'canvas_bachelor'
          AND fm.is_enabled = TRUE

        EXCEPT

        SELECT m.course_id, m.assignment_id
        FROM jsonb_to_recordset(p_milestones) AS m(
            course_id BIGINT,
            assignment_id BIGINT
        )
    ) OR EXISTS (
        SELECT m.course_id, m.assignment_id
        FROM jsonb_to_recordset(p_milestones) AS m(
            course_id BIGINT,
            assignment_id BIGINT
        )

        EXCEPT

        SELECT fm.canvas_course_id, fm.canvas_assignment_id
        FROM public.final_project_canvas_milestones AS fm
        JOIN public.canvas_assessment_courses AS ac
          ON ac.scope = fm.scope
         AND ac.canvas_course_id = fm.canvas_course_id
         AND ac.is_enabled = TRUE
        WHERE fm.scope = 'canvas_bachelor'
          AND fm.is_enabled = TRUE
    ) THEN
        RAISE EXCEPTION 'Milestone list does not exactly match enabled Final Project configuration.';
    END IF;

    -- A cache replacement must not attempt to insert the same submission
    -- more than once for a student and assignment.
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_rows) AS r(
            canvas_course_id BIGINT,
            canvas_assignment_id BIGINT
        )
        GROUP BY r.canvas_course_id, r.canvas_assignment_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Canvas replacement rows contain duplicate assignments.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_rows) AS r(
            canvas_course_id BIGINT,
            canvas_assignment_id BIGINT
        )
        WHERE NOT EXISTS (
            SELECT 1
            FROM jsonb_to_recordset(p_milestones) AS m(
                course_id BIGINT,
                assignment_id BIGINT
            )
            WHERE m.course_id = r.canvas_course_id
              AND m.assignment_id = r.canvas_assignment_id
        )
    ) THEN
        RAISE EXCEPTION 'Canvas replacement row is outside the configured milestone set.';
    END IF;

    DELETE FROM public.canvas_submissions AS existing
    WHERE existing.canvas_student_id = p_canvas_student_id
      AND EXISTS (
          SELECT 1
          FROM jsonb_to_recordset(p_milestones) AS m(
              course_id BIGINT,
              assignment_id BIGINT
          )
          WHERE m.course_id = existing.canvas_course_id
            AND m.assignment_id = existing.canvas_assignment_id
      );

    INSERT INTO public.canvas_submissions (
        canvas_course_id,
        canvas_assignment_id,
        canvas_student_id,
        submission_type,
        submitted_at,
        late,
        seconds_late,
        missing,
        workflow_state,
        attempt,
        score,
        grade,
        graded_at,
        excused,
        preview_url,
        synced_at
    )
    SELECT
        r.canvas_course_id,
        r.canvas_assignment_id,
        p_canvas_student_id,
        r.submission_type,
        r.submitted_at,
        COALESCE(r.late, FALSE),
        COALESCE(r.seconds_late, 0),
        COALESCE(r.missing, FALSE),
        r.workflow_state,
        r.attempt,
        r.score,
        r.grade,
        r.graded_at,
        COALESCE(r.excused, FALSE),
        r.preview_url,
        COALESCE(r.synced_at, NOW())
    FROM jsonb_to_recordset(p_rows) AS r(
        canvas_course_id BIGINT,
        canvas_assignment_id BIGINT,
        submission_type TEXT,
        submitted_at TIMESTAMPTZ,
        late BOOLEAN,
        seconds_late INTEGER,
        missing BOOLEAN,
        workflow_state TEXT,
        attempt INTEGER,
        score NUMERIC,
        grade TEXT,
        graded_at TIMESTAMPTZ,
        excused BOOLEAN,
        preview_url TEXT,
        synced_at TIMESTAMPTZ
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.replace_final_project_canvas_submissions(UUID, JSONB, JSONB)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.replace_final_project_canvas_submissions(UUID, JSONB, JSONB)
    TO service_role;

COMMIT;
