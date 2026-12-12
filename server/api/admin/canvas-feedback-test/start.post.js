import {
  createError,
  deleteCookie,
  getCookie,
  getRequestIP,
  readBody,
  setCookie,
  setResponseHeader,
} from 'h3'
import {
  requireStudentViewAdmin,
  STUDENT_VIEW_COOKIE,
} from '~/server/utils/studentView'
import {
  CANVAS_FEEDBACK_ADMIN_TEST_COOKIE,
  CANVAS_FEEDBACK_ADMIN_TEST_DURATION_SECONDS,
} from '~/server/utils/canvasFeedbackAdminTest'
import {
  findCanvasUserByEmail,
  getCanvasUserProfile,
  listUserEnrollments,
} from '~/server/utils/canvasApi'
import {
  hasActiveStudentEnrollment,
  normalizeIdentityEmail,
  parsePositiveCanvasId,
} from '~/server/utils/canvasStudentFeedbackPolicy'

function fail(statusCode, statusMessage) {
  throw createError({ statusCode, statusMessage })
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  setResponseHeader(event, 'Pragma', 'no-cache')

  const { user, service } = await requireStudentViewAdmin(event)
  const now = new Date()
  const nowIso = now.toISOString()

  // Do not allow the two different impersonation/test modes to overlap.
  if (getCookie(event, STUDENT_VIEW_COOKIE)) {
    fail(409, 'End the existing Student View session before starting a Canvas feedback test')
  }

  const { data: activeStudentView, error: studentViewError } = await service
    .from('student_view_sessions')
    .select('id')
    .eq('admin_email', user.email)
    .eq('status', 'active')
    .gt('expires_at', nowIso)
    .is('ended_at', null)
    .limit(1)
    .maybeSingle()

  if (studentViewError) {
    fail(500, 'Unable to check for an active Student View session')
  }

  if (activeStudentView) {
    fail(409, 'End the existing Student View session before starting a Canvas feedback test')
  }

  // Expire stale test sessions before checking the one-session-per-admin rule.
  const { error: expireError } = await service
    .from('canvas_feedback_admin_test_sessions')
    .update({ status: 'expired' })
    .eq('admin_email', user.email)
    .eq('status', 'active')
    .lte('expires_at', nowIso)

  if (expireError) {
    fail(500, 'Unable to validate existing Canvas feedback test sessions')
  }

  const { data: activeTest, error: activeTestError } = await service
    .from('canvas_feedback_admin_test_sessions')
    .select('id')
    .eq('admin_email', user.email)
    .eq('status', 'active')
    .gt('expires_at', nowIso)
    .is('ended_at', null)
    .limit(1)
    .maybeSingle()

  if (activeTestError) {
    fail(500, 'Unable to check for an existing Canvas feedback test session')
  }

  if (activeTest) {
    fail(409, 'An active Canvas feedback test already exists. Exit that test before starting another.')
  }

  const body = await readBody(event)

  const email = typeof body?.studentEmail === 'string'
    ? body.studentEmail.trim()
    : ''

  const reason = typeof body?.reason === 'string'
    ? body.reason.trim()
    : ''

  const canvasCourseId = parsePositiveCanvasId(body?.canvasCourseId)

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail(400, 'Enter a valid student email')
  }

  if (reason.length < 10 || reason.length > 1000) {
    fail(400, 'Provide a test reason between 10 and 1000 characters')
  }

  if (body?.studentAuthorized !== true) {
    fail(400, 'Confirm that the student has authorized this troubleshooting test')
  }

  if (!canvasCourseId) {
    fail(400, 'Enter a valid numeric Canvas Course ID')
  }

  const escapedEmail = email.replace(/[\\%_]/g, '\\$&')

  const { data: student, error: studentError } = await service
    .from('students')
    .select('id, email, first_name, last_name')
    .ilike('email', escapedEmail)
    .maybeSingle()

  if (studentError) {
    fail(500, 'Unable to find the SIS student record')
  }

  if (!student) {
    fail(404, 'No SIS student was found for that email')
  }

  if (normalizeIdentityEmail(student.email) !== normalizeIdentityEmail(email)) {
    fail(409, 'The email does not uniquely identify the selected SIS student')
  }

  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', student.id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    fail(500, 'Unable to verify Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'The student’s Final Project assessment has not been activated')
  }

  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', canvasCourseId)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    fail(500, 'Unable to verify Canvas course configuration')
  }

  if (!courseConfig) {
    fail(403, 'This Canvas course is not enabled for Bachelor assessment feedback')
  }

  const { data: selectedAssignments, error: assignmentsError } = await service
    .from('canvas_assessment_assignments')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', canvasCourseId)
    .eq('is_assessment', true)
    .limit(1)

  if (assignmentsError) {
    fail(500, 'Unable to verify selected Canvas assessment assignments')
  }

  if (!selectedAssignments?.length) {
    fail(403, 'No assessment assignments have been selected for this Canvas course')
  }

  // Find the Canvas account by the exact SIS email, then verify its live
  // primary_email and active course enrollment independently.
  let canvasUser

  try {
    canvasUser = await findCanvasUserByEmail(student.email)
  } catch (error) {
    console.error('Canvas admin test email lookup failed:', {
      statusCode: error?.statusCode,
      message: error?.message,
    })
    fail(502, 'Canvas account lookup is temporarily unavailable')
  }

  const canvasStudentId = parsePositiveCanvasId(canvasUser?.id)

  if (!canvasStudentId) {
    fail(404, 'No exact Canvas account match was found for the SIS student email')
  }

  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(canvasStudentId),
      listUserEnrollments(canvasStudentId),
    ])
  } catch (error) {
    console.error('Canvas admin test identity verification failed:', {
      statusCode: error?.statusCode,
      message: error?.message,
    })

    if (error?.statusCode === 404) {
      fail(404, 'The Canvas Student ID could not be found')
    }

    fail(502, 'Canvas identity verification is temporarily unavailable')
  }

  const sisEmail = normalizeIdentityEmail(student.email)
  const canvasEmail = normalizeIdentityEmail(profile?.primary_email)

  if (!sisEmail || !canvasEmail || sisEmail !== canvasEmail) {
    fail(403, 'The live Canvas primary email does not match the selected SIS student email')
  }

  if (!hasActiveStudentEnrollment(enrollments, canvasCourseId)) {
    fail(403, 'The Canvas account does not have an active student enrollment in this course')
  }

  // Resolve the internal Canvas UUID used by synchronized submission attempts.
  // This updates only the Canvas cache; it does not touch identity links.
  const { data: canvasStudent, error: canvasStudentError } = await service
    .from('canvas_students')
    .upsert({
      canvas_user_id: canvasStudentId,
      name: profile?.name || profile?.short_name || null,
      email: profile.primary_email,
      synced_at: nowIso,
    }, { onConflict: 'canvas_user_id' })
    .select('id, canvas_user_id')
    .single()

  if (canvasStudentError || !canvasStudent) {
    console.error('Canvas admin test cache resolution failed:', canvasStudentError)
    fail(500, 'Unable to resolve the verified Canvas student record')
  }

  const expiresAt = new Date(
    now.getTime() + CANVAS_FEEDBACK_ADMIN_TEST_DURATION_SECONDS * 1000,
  )

  const { data: session, error: sessionError } = await service
    .from('canvas_feedback_admin_test_sessions')
    .insert({
      admin_email: user.email,
      student_id: student.id,
      student_email: student.email,
      canvas_user_id: canvasStudentId,
      canvas_student_id: canvasStudent.id,
      canvas_course_id: canvasCourseId,
      reason,
      student_authorized: true,
      status: 'active',
      started_at: nowIso,
      expires_at: expiresAt.toISOString(),
    })
    .select('id, student_id, student_email, canvas_user_id, canvas_course_id, started_at, expires_at')
    .single()

  if (sessionError || !session) {
    if (sessionError?.code === '23505') {
      fail(409, 'An active Canvas feedback test already exists for this administrator')
    }

    console.error('Canvas feedback admin test session creation failed:', sessionError)
    fail(500, 'Unable to create the Canvas feedback test session. Confirm that its database migration has been applied.')
  }

  const { error: auditError } = await service.from('audit_log').insert({
    admin_email: user.email,
    action: 'canvas_feedback_admin_test_started',
    entity_type: 'student',
    entity_id: student.id,
    ip_address: getRequestIP(event, { xForwardedFor: true }) || null,
    details: {
      session_id: session.id,
      student_email: student.email,
      canvas_user_id: canvasStudentId,
      canvas_course_id: canvasCourseId,
      reason,
      student_authorized: true,
      expires_at: expiresAt.toISOString(),
    },
  })

  if (auditError) {
    await service
      .from('canvas_feedback_admin_test_sessions')
      .update({ status: 'ended', ended_at: new Date().toISOString() })
      .eq('id', session.id)

    fail(500, 'The audit event could not be recorded; the test session was not started')
  }

  // Clear any stale test cookie only after the new session is safely created.
  deleteCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE, { path: '/' })

  setCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE, session.id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: CANVAS_FEEDBACK_ADMIN_TEST_DURATION_SECONDS,
  })

  return {
    success: true,
    data: {
      sessionId: session.id,
      studentEmail: student.email,
      studentName: [student.first_name, student.last_name].filter(Boolean).join(' ').trim(),
      canvasCourseId,
      startedAt: session.started_at,
      expiresAt: session.expires_at,
    },
  }
})
