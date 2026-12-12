import { createError, deleteCookie, getCookie, setResponseHeader } from 'h3'
import { requireStudentViewAdmin } from '~/server/utils/studentView'
import {
  CANVAS_FEEDBACK_ADMIN_TEST_COOKIE,
} from '~/server/utils/canvasFeedbackAdminTest'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  setResponseHeader(event, 'Pragma', 'no-cache')

  const { user, service } = await requireStudentViewAdmin(event)
  const sessionId = getCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE)

  if (!sessionId) {
    return { active: false }
  }

  const { data: session, error } = await service
    .from('canvas_feedback_admin_test_sessions')
    .select(`
      id, student_email, student_id, canvas_user_id,
      canvas_course_id, reason, started_at, expires_at,
      status, student_authorized, ended_at
    `)
    .eq('id', sessionId)
    .eq('admin_email', user.email)
    .maybeSingle()

  if (error) {
    console.error('Canvas feedback admin test status lookup failed:', error)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to verify Canvas feedback test status',
    })
  }

  if (
    !session ||
    session.status !== 'active' ||
    session.student_authorized !== true ||
    session.ended_at ||
    new Date(session.expires_at).getTime() <= Date.now()
  ) {
    if (session?.status === 'active') {
      const { error: expireError } = await service
        .from('canvas_feedback_admin_test_sessions')
        .update({ status: 'expired' })
        .eq('id', session.id)
        .eq('status', 'active')

      if (expireError) {
        console.error('Canvas feedback admin test expiry update failed:', expireError)
        throw createError({
          statusCode: 500,
          statusMessage: 'Unable to expire the Canvas feedback test session',
        })
      }
    }

    deleteCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE, { path: '/' })
    return { active: false }
  }

  return {
    active: true,
    data: {
      sessionId: session.id,
      studentId: session.student_id,
      studentEmail: session.student_email,
      canvasUserId: session.canvas_user_id,
      canvasCourseId: session.canvas_course_id,
      reason: session.reason,
      startedAt: session.started_at,
      expiresAt: session.expires_at,
    },
  }
})
