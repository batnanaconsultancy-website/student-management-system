import {
  createError,
  deleteCookie,
  getCookie,
  getRequestIP,
  setResponseHeader,
} from 'h3'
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
    deleteCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE, { path: '/' })
    return { success: true, ended: false }
  }

  const { data: session, error: lookupError } = await service
    .from('canvas_feedback_admin_test_sessions')
    .select('id, student_id, student_email, status')
    .eq('id', sessionId)
    .eq('admin_email', user.email)
    .maybeSingle()

  if (lookupError) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to load Canvas feedback test session',
    })
  }

  if (!session || session.status !== 'active') {
    deleteCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE, { path: '/' })
    return { success: true, ended: false }
  }

  const endedAt = new Date().toISOString()

  const { data: endedSession, error: updateError } = await service
    .from('canvas_feedback_admin_test_sessions')
    .update({ status: 'ended', ended_at: endedAt })
    .eq('id', session.id)
    .eq('status', 'active')
    .select('id')
    .maybeSingle()

  if (updateError) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to end Canvas feedback test session',
    })
  }

  deleteCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE, { path: '/' })

  if (!endedSession) {
    return { success: true, ended: false }
  }

  const { error: auditError } = await service.from('audit_log').insert({
    admin_email: user.email,
    action: 'canvas_feedback_admin_test_ended',
    entity_type: 'student',
    entity_id: session.student_id,
    ip_address: getRequestIP(event, { xForwardedFor: true }) || null,
    details: {
      session_id: session.id,
      student_email: session.student_email,
      ended_at: endedAt,
    },
  })

  if (auditError) {
    console.error('Canvas feedback admin test end audit failed:', {
      sessionId: session.id,
      adminEmail: user.email,
      error: auditError,
    })

    return {
      success: true,
      ended: true,
      endedAt,
      auditRecorded: false,
    }
  }

  return {
    success: true,
    ended: true,
    endedAt,
    auditRecorded: true,
  }
})
