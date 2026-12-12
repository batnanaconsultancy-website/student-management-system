import { createError, getCookie } from 'h3'
import { requireStudentViewAdmin } from '~/server/utils/studentView'

export const CANVAS_FEEDBACK_ADMIN_TEST_COOKIE =
  'canvas_feedback_admin_test_session'

export const CANVAS_FEEDBACK_ADMIN_TEST_DURATION_SECONDS = 10 * 60

function forbidden(message = 'Canvas feedback test access is not permitted') {
  throw createError({ statusCode: 403, statusMessage: message })
}

export async function requireCanvasFeedbackAdminTestSession(event) {
  const { user, service } = await requireStudentViewAdmin(event)
  const sessionId = getCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE)

  if (!sessionId) {
    forbidden('No active Canvas feedback test session')
  }

  const { data: session, error } = await service
    .from('canvas_feedback_admin_test_sessions')
    .select(`
      id,
      admin_email,
      student_id,
      student_email,
      canvas_user_id,
      canvas_student_id,
      canvas_course_id,
      reason,
      student_authorized,
      status,
      started_at,
      expires_at,
      ended_at
    `)
    .eq('id', sessionId)
    .eq('admin_email', user.email)
    .eq('status', 'active')
    .eq('student_authorized', true)
    .gt('expires_at', new Date().toISOString())
    .is('ended_at', null)
    .maybeSingle()

  if (error) {
    console.error('Canvas feedback admin test session lookup failed:', error)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to validate the Canvas feedback test session',
    })
  }

  if (!session) {
    forbidden('Canvas feedback test session is invalid or has expired')
  }

  return { user, service, session }
}
