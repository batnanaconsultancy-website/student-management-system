BEGIN;

CREATE OR REPLACE FUNCTION public.update_student_status_based_on_season_progress()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_student RECORD;
    v_current_order INTEGER;
    v_expected_order INTEGER;
    v_current_progress NUMERIC;
    v_expected_progress NUMERIC;
    v_previous_progress NUMERIC;
    v_new_status TEXT;
BEGIN
    FOR v_student IN
        SELECT s.id, s.current_season_id, s.expected_season_id
        FROM public.students s
        WHERE s.current_season_id IS NOT NULL
          AND s.expected_season_id IS NOT NULL
    LOOP
        SELECT order_in_program
        INTO v_current_order
        FROM public.seasons
        WHERE id = v_student.current_season_id;

        SELECT order_in_program
        INTO v_expected_order
        FROM public.seasons
        WHERE id = v_student.expected_season_id;

        SELECT COALESCE(progress_percentage, 0)
        INTO v_current_progress
        FROM public.student_season_progress
        WHERE student_id = v_student.id
          AND season_id = v_student.current_season_id;

        SELECT COALESCE(progress_percentage, 0)
        INTO v_expected_progress
        FROM public.student_season_progress
        WHERE student_id = v_student.id
          AND season_id = v_student.expected_season_id;

        v_current_progress := COALESCE(v_current_progress, 0);
        v_expected_progress := COALESCE(v_expected_progress, 0);
        v_previous_progress := 0;

        -- The scraper advances current_season_id as soon as a season
        -- reaches 75%. Read the immediately preceding program season
        -- independently so that its completion is not lost.
        IF v_current_order IS NOT NULL
           AND v_current_order = v_expected_order THEN
            SELECT COALESCE(MIN(COALESCE(previous_progress.progress_percentage, 0)), 0)
            INTO v_previous_progress
            FROM public.seasons previous_season
            LEFT JOIN public.student_season_progress previous_progress
              ON previous_progress.student_id = v_student.id
             AND previous_progress.season_id = previous_season.id
            WHERE previous_season.program_id = (
                SELECT current_season.program_id
                FROM public.seasons current_season
                WHERE current_season.id = v_student.current_season_id
            )
              AND previous_season.order_in_program = (
                  SELECT MAX(prior_season.order_in_program)
                  FROM public.seasons prior_season
                  WHERE prior_season.program_id = (
                      SELECT current_season.program_id
                      FROM public.seasons current_season
                      WHERE current_season.id = v_student.current_season_id
                  )
                    AND prior_season.order_in_program < v_current_order
              );
        END IF;

        IF v_current_order IS NULL OR v_expected_order IS NULL THEN
            v_new_status := 'Unknown';

        ELSIF v_current_order > v_expected_order THEN
            v_new_status := 'Ahead';

        -- Also handle a stale current_season_id whose own progress has
        -- already reached the 75% completion threshold.
        ELSIF v_current_progress >= 75 THEN
            IF v_expected_progress > 0 THEN
                v_new_status := 'Ahead';
            ELSE
                v_new_status := 'On Track';
            END IF;

        ELSIF v_current_order = v_expected_order THEN
            -- The preceding season is what qualified the student to
            -- advance to this season at the 75% completion threshold.
            IF v_previous_progress >= 75 THEN
                IF v_expected_progress > 0 THEN
                    v_new_status := 'Ahead';
                ELSE
                    v_new_status := 'On Track';
                END IF;
            ELSIF v_current_progress >= 60 THEN
                v_new_status := 'On Track';
            ELSIF v_current_progress >= 40 THEN
                v_new_status := 'Monitor';
            ELSE
                v_new_status := 'At Risk';
            END IF;

        ELSE
            -- The student is still in a season earlier than the one
            -- scheduled for the cohort.
            v_new_status := 'At Risk';
        END IF;

        UPDATE public.students
        SET status = v_new_status,
            updated_at = NOW()
        WHERE id = v_student.id;
    END LOOP;

    UPDATE public.students
    SET status = 'Unknown',
        updated_at = NOW()
    WHERE (current_season_id IS NULL OR expected_season_id IS NULL)
      AND (status IS NULL OR status NOT IN
           ('On Track', 'At Risk', 'Monitor', 'Ahead', 'Unknown'));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_student_status_based_on_season_progress() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_student_status_based_on_season_progress() TO service_role;

COMMIT;
