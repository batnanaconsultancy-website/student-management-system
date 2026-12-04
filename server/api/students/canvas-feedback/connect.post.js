import { createError, readBody } from 'h3'
import {
  serverSupabaseClient,
  serverSupabaseServiceRole,
} from '#supabase/server'
import {
  resolveStudentViewContext,
  rejectStudentViewWrites,
} from '~/server/utils/studentView'
import {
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

// POST /api/students/canvas-feedback/connect
// Body: { canvasStudentId, canvasCourseId }
export default defineEventHandler(async (event) => {
  // Reject even stale Student View cookies before doing any work.
  rejectStudentViewWrites(event)

  const authenticatedClient = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, authenticatedClient)

  if (context.isStudentView) {
    fail(403, 'Canvas Assessment Feedback is unavailable in Student View')
  }

  const student = context.student
  const service = serverSupabaseServiceRole(event)
  const body = await readBody(event)

  const canvasStudentId = parsePositiveCanvasId(body?.canvasStudentId)
  const canvasCourseId = parsePositiveCanvasId(body?.canvasCourseId)

  if (!canvasStudentId || !canvasCourseId) {
    fail(400, 'Enter a valid numeric Canvas Student ID and Course ID')
  }

  // Existing administrator-managed Final Project eligibility.
  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', student.id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    console.error('Canvas feedback eligibility lookup failed:', finalProjectError)
    fail(500, 'Unable to verify Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'Your Final Project assessment has not been activated')
  }

  // Only enabled Bachelor courses are eligible.
  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', canvasCourseId)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    console.error('Canvas feedback course lookup failed:', courseError)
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
    console.error('Canvas feedback assignment lookup failed:', assignmentsError)
    fail(500, 'Unable to verify Canvas assessment assignments')
  }

  if (!selectedAssignments?.length) {
    fail(403, 'No assessment assignments have been selected for this Canvas course')
  }

  // Live Canvas identity and enrollment verification.
  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(canvasStudentId),
      listUserEnrollments(canvasStudentId),
    ])
  } catch (error) {
    console.error('Canvas identity verification failed:', {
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
    fail(403, 'The Canvas account email does not match your SIS email. Contact an administrator to verify your account.')
  }

  if (!hasActiveStudentEnrollment(enrollments, canvasCourseId)) {
    fail(403, 'Your Canvas account does not have an active student enrollment in this course')
  }

  // Resolve the internal Canvas student UUID. The identity-link table
  // references this UUID, NOT the numeric Canvas user ID.
  const { data: canvasStudent, error: canvasStudentError } = await service
    .from('canvas_students')
    .upsert({
      canvas_user_id: canvasStudentId,
      name: profile?.name || profile?.short_name || null,
      email: profile.primary_email,
      synced_at: new Date().toISOString(),
    }, { onConflict: 'canvas_user_id' })
    .select('id, canvas_user_id')
    .single()

  if (canvasStudentError || !canvasStudent) {
    console.error('Canvas student cache lookup failed:', canvasStudentError)
    fail(500, 'Unable to resolve the verified Canvas account')
  }

  // Check both sides of the one-to-one relationship.
  const { data: sisLink, error: sisLinkError } = await service
    .from('canvas_student_identity_links')
    .select('sis_student_id, canvas_student_id')
    .eq('sis_student_id', student.id)
    .maybeSingle()

  if (sisLinkError) {
    console.error('SIS identity-link lookup failed:', sisLinkError)
    fail(500, 'Unable to verify the existing Canvas account link')
  }

  const { data: canvasLink, error: canvasLinkError } = await service
    .from('canvas_student_identity_links')
    .select('sis_student_id, canvas_student_id')
    .eq('canvas_student_id', canvasStudent.id)
    .maybeSingle()

  if (canvasLinkError) {
    console.error('Canvas identity-link lookup failed:', canvasLinkError)
    fail(500, 'Unable to verify the existing Canvas account link')
  }

  if (sisLink || canvasLink) {
    const samePair =
      sisLink?.sis_student_id === student.id &&
      sisLink?.canvas_student_id === canvasStudent.id &&
      canvasLink?.sis_student_id === student.id &&
      canvasLink?.canvas_student_id === canvasStudent.id

    if (samePair) {
      return {
        success: true,
        connected: true,
        alreadyConnected: true,
        canvasStudentId,
        canvasCourseId,
      }
    }

    fail(409, 'A different Canvas account is already linked, or this Canvas account belongs to another SIS student. Contact an administrator.')
  }

  const { error: linkError } = await service
    .from('canvas_student_identity_links')
    .insert({
      sis_student_id: student.id,
      canvas_student_id: canvasStudent.id,
      verified_email: canvasEmail,
      verification_method: 'canvas_primary_email',
    })

  if (linkError) {
    if (linkError.code === '23505') {
      fail(409, 'This SIS or Canvas account has already been linked. Refresh and contact an administrator if the problem continues.')
    }

    console.error('Canvas identity-link insert failed:', linkError)
    fail(500, 'Unable to save the verified Canvas account link')
  }

  return {
    success: true,
    connected: true,
    alreadyConnected: false,
    canvasStudentId,
    canvasCourseId,
  }
})
