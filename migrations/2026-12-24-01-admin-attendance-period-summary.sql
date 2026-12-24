BEGIN;

CREATE OR REPLACE FUNCTION public.get_admin_attendance_period_summary(
    p_period_start DATE
)
RETURNS TABLE (
    student_id UUID,
    calendar_coverage_status TEXT,
    scheduled_attended BIGINT,
    scheduled_total BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth
AS $function$
DECLARE
    v_reporting_date DATE := timezone('Europe/Amsterdam', now())::DATE;
    v_period_end DATE;
BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Admin attendance reporting requires service role'
            USING ERRCODE = '42501';
    END IF;

    IF p_period_start IS NULL
       OR (EXTRACT(MONTH FROM p_period_start)::INTEGER NOT IN (4, 10))
       OR EXTRACT(DAY FROM p_period_start)::INTEGER <> 1 THEN
        RAISE EXCEPTION 'Period must start on 1 April or 1 October'
            USING ERRCODE = '22023';
    END IF;

    v_period_end := (p_period_start + INTERVAL '6 months')::DATE;

    RETURN QUERY
    WITH bachelor_students AS (
        SELECT s.id, s.program_id, s.cohort_id
        FROM public.students AS s
        WHERE s.program_id IN (
            'bd715dd5-dc5a-414a-98f9-660274fd60e0'::UUID,
            'c266131f-8e5e-4f39-9711-54523d65ea24'::UUID,
            '07bc935a-c743-4cab-b10c-a1d231eaf3e2'::UUID
        )
    ),
    coverage AS (
        SELECT
            bs.id AS student_id,
            COALESCE(cov.coverage_status, 'unmatched')::TEXT AS status
        FROM bachelor_students AS bs
        LEFT JOIN public.bachelor_attendance_schedule_coverage AS cov
          ON cov.program_id = bs.program_id
         AND cov.cohort_id = bs.cohort_id
    ),
    weekly AS (
        SELECT
            bs.id AS student_id,
            w.timeline_date,
            CASE WHEN w.no_class_week OR w.no_workshop_week
                THEN 0 ELSE w.scheduled_workshop END::BIGINT AS workshops_total,
            CASE WHEN w.no_class_week
                THEN 0 ELSE w.scheduled_mentoring END::BIGINT AS mentoring_total,
            CASE WHEN w.no_class_week
                THEN 0 ELSE w.scheduled_standups END::BIGINT AS standups_total,
            CASE WHEN w.no_class_week
                THEN 0 ELSE w.scheduled_squad_meeting END::BIGINT AS squad_total,
            COALESCE(a.workshops, 0)::BIGINT AS workshops_attended,
            COALESCE(a.mentoring, 0)::BIGINT AS mentoring_attended,
            COALESCE(a.standups, 0)::BIGINT AS standups_attended,
            COALESCE(a.squad, 0)::BIGINT AS squad_attended
        FROM bachelor_students AS bs
        JOIN public.bachelor_attendance_schedule_weeks AS w
          ON w.program_id = bs.program_id
         AND w.cohort_id = bs.cohort_id
         AND w.timeline_date >= p_period_start
         AND w.timeline_date < v_period_end
         AND w.timeline_date <= v_reporting_date
         AND EXISTS (
             SELECT 1
             FROM public.program_cohort_seasons AS pcs
             WHERE pcs.program_id = w.program_id
               AND pcs.cohort_id = w.cohort_id
               AND w.timeline_date BETWEEN pcs.start_date AND pcs.end_date
         )
        LEFT JOIN LATERAL (
            SELECT
                COUNT(*) FILTER (WHERE bar.session_type = 'workshop') AS workshops,
                COUNT(*) FILTER (WHERE bar.session_type = 'mentoring') AS mentoring,
                COUNT(*) FILTER (WHERE bar.session_type = 'standup') AS standups,
                COUNT(*) FILTER (WHERE bar.session_type = 'squad_meeting') AS squad
            FROM public.bachelor_attendance_records AS bar
            WHERE bar.student_id = bs.id
              AND bar.program_id = bs.program_id
              AND bar.cohort_id = bs.cohort_id
              AND bar.session_date >= w.timeline_date
              AND bar.session_date < w.timeline_date + 7
              AND bar.session_date <= v_reporting_date
              AND bar.session_date >= p_period_start
              AND bar.session_date < v_period_end
              AND bar.eligibility_status = 'eligible'
        ) AS a ON TRUE
    ),
    totals AS (
        SELECT
            weekly.student_id,
            SUM(
                LEAST(workshops_total, workshops_attended)
                + LEAST(mentoring_total, mentoring_attended)
                + LEAST(standups_total, standups_attended)
                + LEAST(squad_total, squad_attended)
            )::BIGINT AS attended,
            SUM(
                workshops_total + mentoring_total + standups_total + squad_total
            )::BIGINT AS planned
        FROM weekly
        GROUP BY weekly.student_id
    )
    SELECT
        bs.id,
        coverage.status,
        CASE WHEN coverage.status = 'matched'
            THEN COALESCE(totals.attended, 0)::BIGINT
            ELSE NULL::BIGINT
        END,
        CASE WHEN coverage.status = 'matched'
            THEN COALESCE(totals.planned, 0)::BIGINT
            ELSE NULL::BIGINT
        END
    FROM bachelor_students AS bs
    JOIN coverage ON coverage.student_id = bs.id
    LEFT JOIN totals ON totals.student_id = bs.id
    ORDER BY bs.id;
END;
$function$;

REVOKE ALL
ON FUNCTION public.get_admin_attendance_period_summary(DATE)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE
ON FUNCTION public.get_admin_attendance_period_summary(DATE)
TO service_role;

COMMENT ON FUNCTION public.get_admin_attendance_period_summary(DATE) IS
'Admin-only per-student scheduled meeting attendance totals for an April/October reporting period. Requires service_role.';

COMMIT;
