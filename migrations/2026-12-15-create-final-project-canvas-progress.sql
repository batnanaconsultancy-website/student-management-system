-- Per-SIS-student Canvas identity onboarding and progress-sync status.
-- Actual identity remains in canvas_student_identity_links.
-- Actual submission evidence remains in canvas_submissions.
BEGIN;

CREATE TABLE IF NOT EXISTS public.final_project_canvas_sync_status (
    sis_student_id UUID PRIMARY KEY
        REFERENCES public.students(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending',
            'linked',
            'manual_review',
            'sync_error',
            'unconfigured'
        )),
    last_attempt_at TIMESTAMPTZ,
    last_successful_sync_at TIMESTAMPTZ,
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.final_project_canvas_sync_status
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.final_project_canvas_sync_status
    FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.final_project_canvas_sync_status
    TO service_role;

-- Replace only one Canvas student's configured Final Project milestone rows.
-- The delete and insert run in the same PostgreSQL transaction.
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

    -- Serialize concurrent refreshes for the same Canvas student.
    PERFORM 1
    FROM public.canvas_students
    WHERE id = p_canvas_student_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Canvas student record was not found.';
    END IF;

    -- Do not permit replacement rows outside the explicitly supplied
    -- configured milestone set.
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_rows) AS r(
            canvas_course_id BIGINT,
            canvas_assignment_id BIGINT
        )
        LEFT JOIN jsonb_to_recordset(p_milestones) AS m(
            course_id BIGINT,
            assignment_id BIGINT
        )
          ON m.course_id = r.canvas_course_id
         AND m.assignment_id = r.canvas_assignment_id
        WHERE m.course_id IS NULL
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
