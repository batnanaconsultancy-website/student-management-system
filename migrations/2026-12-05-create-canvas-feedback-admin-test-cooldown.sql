-- Isolated cooldown for temporary administrator Canvas feedback test sessions.
-- This does not read or modify the real student reflection cooldown table.

BEGIN;

CREATE TABLE IF NOT EXISTS public.canvas_feedback_admin_test_reflection_rate_limits (
    session_id UUID PRIMARY KEY
        REFERENCES public.canvas_feedback_admin_test_sessions(id) ON DELETE CASCADE,
    last_requested_at TIMESTAMPTZ NOT NULL,
    cooldown_until TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.canvas_feedback_admin_test_reflection_rate_limits
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.canvas_feedback_admin_test_reflection_rate_limits
    FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.canvas_feedback_admin_test_reflection_rate_limits
    TO service_role;

CREATE OR REPLACE FUNCTION public.claim_canvas_feedback_admin_test_reflection_cooldown(
    p_session_id UUID,
    p_cooldown_seconds INTEGER DEFAULT 30
)
RETURNS TABLE (
    allowed BOOLEAN,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_claimed BOOLEAN := FALSE;
    v_retry_after INTEGER := 0;
BEGIN
    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'An administrator test session ID is required';
    END IF;

    IF p_cooldown_seconds IS NULL
       OR p_cooldown_seconds < 1
       OR p_cooldown_seconds > 3600 THEN
        RAISE EXCEPTION 'Cooldown must be between 1 and 3600 seconds';
    END IF;

    -- A cooldown can only be claimed for a currently authorized,
    -- active, unexpired administrator test session.
    PERFORM 1
    FROM public.canvas_feedback_admin_test_sessions AS test_session
    WHERE test_session.id = p_session_id
      AND test_session.status = 'active'
      AND test_session.student_authorized = TRUE
      AND test_session.ended_at IS NULL
      AND test_session.expires_at > clock_timestamp();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Administrator test session is not active or has expired';
    END IF;

    INSERT INTO public.canvas_feedback_admin_test_reflection_rate_limits AS current_limit (
        session_id,
        last_requested_at,
        cooldown_until,
        created_at,
        updated_at
    )
    VALUES (
        p_session_id,
        clock_timestamp(),
        clock_timestamp() + pg_catalog.make_interval(secs => p_cooldown_seconds),
        clock_timestamp(),
        clock_timestamp()
    )
    ON CONFLICT (session_id)
    DO UPDATE SET
        last_requested_at = clock_timestamp(),
        cooldown_until = clock_timestamp()
            + pg_catalog.make_interval(secs => p_cooldown_seconds),
        updated_at = clock_timestamp()
    WHERE current_limit.cooldown_until <= clock_timestamp()
    RETURNING TRUE INTO v_claimed;

    IF v_claimed THEN
        RETURN QUERY SELECT TRUE, 0;
        RETURN;
    END IF;

    SELECT GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (
            rate_limit.cooldown_until - clock_timestamp()
        )))::INTEGER
    )
    INTO v_retry_after
    FROM public.canvas_feedback_admin_test_reflection_rate_limits AS rate_limit
    WHERE rate_limit.session_id = p_session_id;

    RETURN QUERY SELECT FALSE, COALESCE(v_retry_after, p_cooldown_seconds);
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_canvas_feedback_admin_test_reflection_cooldown(UUID, INTEGER)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_canvas_feedback_admin_test_reflection_cooldown(UUID, INTEGER)
    TO service_role;

COMMIT;
