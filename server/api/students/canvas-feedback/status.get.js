import { createError, getCookie } from 'h3'
import {
  serverSupabaseClient,
  serverSupabaseServiceRole,
} from '#supabase/server'
import {
  resolveStudentViewContext,
  STUDENT_VIEW_COOKIE,
} from '~/server/utils/studentView'
import { getCanvasUserProfile } from '~/server/utils/canvasApi'
import { normalizeIdentityEmail } from '~/server/utils/canvasStudentFeedbackPolicy'

function fail(statusCode, statusMessage) {
  throw createError({ statusCode, statusMessage })
}

export default defineEventHandler(async (event) => {
  // Student View is prohibited, including stale cookies.
  if (getCookie(event, STUDENT_VIEW_COOKIE)) {
    fail(403, 'Canvas Assessment Feedback is unavailable in Student View')
  }

  const authenticatedClient = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, authenticatedClient)

  if (context.isStudentView || !context.student?.id) {
    fail(403, 'Canvas feedback is available only to the authenticated student')
  }

  const service = serverSupabaseServiceRole(event)

  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', context.student.id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    console.error('Canvas feedback status eligibility lookup failed:', finalProjectError)
    fail(500, 'Unable to verify Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'Your Final Project assessment has not been activated')
  }

  const { data: identityLink, error: identityError } = await service
    .from('canvas_student_identity_links')
    .select('canvas_student_id, verified_email')
    .eq('sis_student_id', context.student.id)
    .maybeSingle()

  if (identityError) {
    console.error('Canvas feedback status identity lookup failed:', identityError)
    fail(500, 'Unable to verify your linked Canvas account')
  }

  if (!identityLink) {
    return { connected: false }
  }

  const { data: linkedStudent, error: linkedStudentError } = await service
    .from('canvas_students')
    .select('canvas_user_id')
    .eq('id', identityLink.canvas_student_id)
    .maybeSingle()

  if (linkedStudentError || !linkedStudent?.canvas_user_id) {
    console.error('Canvas feedback status Canvas student lookup failed:', linkedStudentError)
    fail(500, 'Unable to resolve your linked Canvas account')
  }

  let profile

  try {
    profile = await getCanvasUserProfile(linkedStudent.canvas_user_id)
  } catch (error) {
    console.error('Canvas feedback status live profile check failed:', {
      statusCode: error?.statusCode,
      message: error?.message,
    })
    fail(502, 'Canvas verification is temporarily unavailable')
  }

  const sisEmail = normalizeIdentityEmail(context.student.email)
  const canvasEmail = normalizeIdentityEmail(profile?.primary_email)
  const verifiedEmail = normalizeIdentityEmail(identityLink.verified_email)

  if (
    !sisEmail ||
    !canvasEmail ||
    sisEmail !== canvasEmail ||
    canvasEmail !== verifiedEmail
  ) {
    return {
      connected: false,
      reason: 'identity_mismatch',
    }
  }

  return {
    connected: true,
    verifiedEmail: canvasEmail,
  }
})
