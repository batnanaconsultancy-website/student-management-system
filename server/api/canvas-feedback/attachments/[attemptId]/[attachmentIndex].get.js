import {
  createError,
  getCookie,
  getRouterParam,
  setResponseHeader,
} from 'h3'
import {
  serverSupabaseClient,
  serverSupabaseServiceRole,
} from '#supabase/server'
import {
  resolveStudentViewContext,
  STUDENT_VIEW_COOKIE,
} from '~/server/utils/studentView'
import {
  requireCanvasFeedbackAdminTestSession,
  CANVAS_FEEDBACK_ADMIN_TEST_COOKIE,
} from '~/server/utils/canvasFeedbackAdminTest'
import {
  getCanvasUserProfile,
  listUserEnrollments,
} from '~/server/utils/canvasApi'
import {
  hasActiveStudentEnrollment,
  normalizeIdentityEmail,
} from '~/server/utils/canvasStudentFeedbackPolicy'
import { isCanvasEvidencePathForAttempt } from '~/server/utils/canvasEvidencePath'
import { downloadPrivateCanvasAttachment } from '~/server/utils/canvasPrivateAttachmentDownload'
import { extractCanvasAttachmentPreview } from '~/server/utils/canvasEvidenceExtractor'

const EVIDENCE_BUCKET = 'canvas-submission-evidence'
const MAX_FILE_BYTES = 20 * 1024 * 1024

function fail(statusCode, statusMessage) {
  throw createError({ statusCode, statusMessage })
}

function validAttemptId(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

async function getAuthorizedAttempt(event, service, attemptId) {
  const adminSessionCookie = getCookie(event, CANVAS_FEEDBACK_ADMIN_TEST_COOKIE)

  if (adminSessionCookie) {
    const { session } = await requireCanvasFeedbackAdminTestSession(event)

    const { data: finalProject, error: finalProjectError } = await service
      .from('final_project_assignments')
      .select('id')
      .eq('student_id', session.student_id)
      .eq('assessment_activated', true)
      .eq('archived', false)
      .maybeSingle()

    if (finalProjectError) {
      console.error('Attachment preview admin eligibility lookup failed:', finalProjectError)
      fail(500, 'Unable to verify the student’s assessment eligibility')
    }

    if (!finalProject) {
      fail(403, 'The student’s Final Project assessment is no longer active')
    }

    const { data: courseConfig, error: courseError } = await service
      .from('canvas_assessment_courses')
      .select('id')
      .eq('scope', 'canvas_bachelor')
      .eq('canvas_course_id', session.canvas_course_id)
      .eq('is_enabled', true)
      .maybeSingle()

    if (courseError) {
      console.error('Attachment preview admin course lookup failed:', courseError)
      fail(500, 'Unable to verify Canvas course configuration')
    }

    if (!courseConfig) {
      fail(403, 'This Canvas course is no longer enabled for feedback')
    }

    let profile
    let enrollments

    try {
      [profile, enrollments] = await Promise.all([
        getCanvasUserProfile(session.canvas_user_id),
        listUserEnrollments(session.canvas_user_id),
      ])
    } catch (error) {
      console.error('Attachment preview admin Canvas verification failed:', error)
      fail(502, 'Canvas verification is temporarily unavailable')
    }

    if (
      normalizeIdentityEmail(profile?.primary_email) !==
      normalizeIdentityEmail(session.student_email)
    ) {
      fail(403, 'The live Canvas account no longer matches the tested student')
    }

    if (!hasActiveStudentEnrollment(enrollments, session.canvas_course_id)) {
      fail(403, 'The Canvas account no longer has an active enrollment in this course')
    }

    const { data: attempt, error: attemptError } = await service
      .from('canvas_submission_attempts')
      .select(`
        id, canvas_course_id, canvas_assignment_id, canvas_student_id,
        attempt, attachments
      `)
      .eq('id', attemptId)
      .eq('canvas_course_id', session.canvas_course_id)
      .eq('canvas_student_id', session.canvas_student_id)
      .maybeSingle()

    if (attemptError) {
      console.error('Attachment preview admin attempt lookup failed:', attemptError)
      fail(500, 'Unable to load the submission attempt')
    }

    if (!attempt) {
      fail(404, 'This submission attempt was not found in the active test session')
    }

    return attempt
  }

  // Normal student access: reject Student View, including stale cookies.
  if (getCookie(event, STUDENT_VIEW_COOKIE)) {
    fail(403, 'Attachment preview is unavailable in Student View')
  }

  const authenticatedClient = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, authenticatedClient)

  if (context.isStudentView || !context.student?.id) {
    fail(403, 'Attachment preview is available only to the authenticated student')
  }

  const student = context.student

  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', student.id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    console.error('Attachment preview student eligibility lookup failed:', finalProjectError)
    fail(500, 'Unable to verify Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'Your Final Project assessment is not active')
  }

  const { data: identityLink, error: identityError } = await service
    .from('canvas_student_identity_links')
    .select('canvas_student_id, verified_email')
    .eq('sis_student_id', student.id)
    .maybeSingle()

  if (identityError) {
    console.error('Attachment preview identity lookup failed:', identityError)
    fail(500, 'Unable to verify your linked Canvas account')
  }

  if (!identityLink) {
    fail(403, 'A verified Canvas account link is required')
  }

  const { data: linkedStudent, error: linkedStudentError } = await service
    .from('canvas_students')
    .select('canvas_user_id')
    .eq('id', identityLink.canvas_student_id)
    .single()

  if (linkedStudentError || !linkedStudent?.canvas_user_id) {
    console.error('Attachment preview Canvas student lookup failed:', linkedStudentError)
    fail(500, 'Unable to resolve your linked Canvas account')
  }

  const { data: attempt, error: attemptError } = await service
    .from('canvas_submission_attempts')
    .select(`
      id, canvas_course_id, canvas_assignment_id, canvas_student_id,
      attempt, attachments
    `)
    .eq('id', attemptId)
    .eq('canvas_student_id', identityLink.canvas_student_id)
    .maybeSingle()

  if (attemptError) {
    console.error('Attachment preview student attempt lookup failed:', attemptError)
    fail(500, 'Unable to load your submission attempt')
  }

  if (!attempt) {
    fail(404, 'This submission attempt was not found in your account')
  }

  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    console.error('Attachment preview student course lookup failed:', courseError)
    fail(500, 'Unable to verify Canvas course configuration')
  }

  if (!courseConfig) {
    fail(403, 'This Canvas course is not enabled for feedback')
  }

  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(linkedStudent.canvas_user_id),
      listUserEnrollments(linkedStudent.canvas_user_id),
    ])
  } catch (error) {
    console.error('Attachment preview student Canvas verification failed:', error)
    fail(502, 'Canvas verification is temporarily unavailable')
  }

  const sisEmail = normalizeIdentityEmail(student.email)
  const canvasEmail = normalizeIdentityEmail(profile?.primary_email)

  if (
    !sisEmail ||
    !canvasEmail ||
    sisEmail !== canvasEmail ||
    canvasEmail !== normalizeIdentityEmail(identityLink.verified_email)
  ) {
    fail(403, 'Your Canvas account no longer matches your verified SIS identity')
  }

  if (!hasActiveStudentEnrollment(enrollments, attempt.canvas_course_id)) {
    fail(403, 'Your Canvas account has no active student enrollment in this course')
  }

  return attempt
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store, no-cache, must-revalidate')
  setResponseHeader(event, 'Pragma', 'no-cache')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Content-Security-Policy', "frame-ancestors 'self'")

  const attemptId = getRouterParam(event, 'attemptId')
  const attachmentIndexValue = getRouterParam(event, 'attachmentIndex')

  if (!validAttemptId(attemptId)) {
    fail(400, 'A valid submission attempt ID is required')
  }

  if (
    typeof attachmentIndexValue !== 'string' ||
    !/^(0|[1-9]\d*)$/.test(attachmentIndexValue)
  ) {
    fail(400, 'A valid attachment index is required')
  }

  const attachmentIndex = Number(attachmentIndexValue)

  if (!Number.isSafeInteger(attachmentIndex)) {
    fail(400, 'A valid attachment index is required')
  }

  const service = serverSupabaseServiceRole(event)
  const attempt = await getAuthorizedAttempt(event, service, attemptId)

  const { data: selectedAssignment, error: selectedError } = await service
    .from('canvas_assessment_assignments')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .eq('is_assessment', true)
    .maybeSingle()

  if (selectedError) {
    console.error('Attachment preview assignment configuration lookup failed:', selectedError)
    fail(500, 'Unable to verify assessment assignment configuration')
  }

  if (!selectedAssignment) {
    fail(403, 'This assignment is not enabled for feedback')
  }

  const attachments = Array.isArray(attempt.attachments) ? attempt.attachments : []
  const file = attachments[attachmentIndex]

  if (!file || file.download_status !== 'archived') {
    fail(404, 'This attachment is not available in private evidence storage')
  }

  const storagePath = file.storage_path

  // Never accept a storage path from the browser. Validate the database path
  // against the exact course, assignment, student and attempt.
  if (!isCanvasEvidencePathForAttempt(storagePath, attempt)) {
    fail(403, 'The attachment does not belong to this submission attempt')
  }

  const filename = String(file.filename || file.display_name || 'attachment')
    .replace(/[\/\\\r\n"]/g, '_')
    .slice(0, 180)

  const extension = filename.toLowerCase().split('.').pop()
  const supportedText = ['docx', 'txt', 'md', 'csv'].includes(extension)
  const isPdf = extension === 'pdf'

  if (!isPdf && !supportedText) {
    fail(415, 'Preview supports PDF, DOCX, TXT, Markdown and CSV files')
  }

  let buffer

  try {
    buffer = await downloadPrivateCanvasAttachment({
      service,
      storagePath,
      attempt,
      maxBytes: MAX_FILE_BYTES,
    })
  } catch (error) {
    if (error?.statusCode === 413) throw error

    console.error('Private Canvas attachment preview download failed:', error)
    fail(502, 'Unable to retrieve the archived attachment')
  }

  if (!buffer.length) {
    fail(422, 'The attachment is empty')
  }

  const encodedFilename = encodeURIComponent(filename)

  if (isPdf) {
    setResponseHeader(event, 'Content-Type', 'application/pdf')
    setResponseHeader(
      event,
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodedFilename}`,
    )
    setResponseHeader(event, 'Content-Length', String(buffer.length))
    return buffer
  }

  let extractedText

  try {
    extractedText = await extractCanvasAttachmentPreview(buffer, filename)
  } catch (error) {
    console.error('Canvas attachment text preview extraction failed:', error)
    fail(422, 'Unable to extract readable text from this attachment')
  }

  if (!extractedText.trim()) {
    fail(422, 'No readable text was found in this attachment')
  }

  setResponseHeader(event, 'Content-Type', 'text/plain; charset=utf-8')
  setResponseHeader(
    event,
    'Content-Disposition',
    `inline; filename*=UTF-8''${encodedFilename}.txt`,
  )

  return extractedText
})
