import { createError, getCookie, getRouterParam, setResponseHeader } from 'h3'
import {
  serverSupabaseClient,
  serverSupabaseServiceRole,
} from '#supabase/server'
import {
  resolveStudentViewContext,
  STUDENT_VIEW_COOKIE,
} from '~/server/utils/studentView'
import {
  getCanvasUserProfile,
  listUserEnrollments,
} from '~/server/utils/canvasApi'
import {
  hasActiveStudentEnrollment,
  normalizeIdentityEmail,
} from '~/server/utils/canvasStudentFeedbackPolicy'
import { isCanvasEvidencePathForAttempt } from '~/server/utils/canvasEvidencePath'
import { extractCanvasSubmissionEvidence } from '~/server/utils/canvasEvidenceExtractor'
import { requestCanvasStudentReflection } from '~/server/utils/canvasStudentReflection'

const EVIDENCE_BUCKET = 'canvas-submission-evidence'

function fail(statusCode, statusMessage) {
  throw createError({ statusCode, statusMessage })
}

function canvasHtmlToText(value) {
  if (typeof value !== 'string' || !value) return ''

  return value
    .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function downloadPrivateEvidence(service, storagePath, attempt, maxBytes) {
  if (!isCanvasEvidencePathForAttempt(storagePath, attempt)) {
    const error = new Error(
      'Archived evidence path does not belong to this submission attempt.',
    )
    error.code = 'CANVAS_EVIDENCE_PATH_MISMATCH'
    throw error
  }

  const { data, error } = await service.storage
    .from(EVIDENCE_BUCKET)
    .createSignedUrl(storagePath, 60)

  if (error) throw error
  if (!data?.signedUrl) {
    throw new Error('Storage did not return a signed download URL.')
  }

  const response = await fetch(data.signedUrl, {
    signal: AbortSignal.timeout(30000),
  })

  if (!response.ok) {
    throw new Error(`Evidence download failed with HTTP ${response.status}.`)
  }

  if (!response.body) {
    throw new Error('Storage returned an empty download stream.')
  }

  const contentLength = Number(response.headers.get('content-length'))

  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body.cancel().catch(() => {})
    const error = new Error('Evidence file exceeds the permitted download size.')
    error.code = 'CANVAS_EVIDENCE_TOO_LARGE'
    throw error
  }

  const reader = response.body.getReader()
  const chunks = []
  let downloadedBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      downloadedBytes += value.byteLength

      if (downloadedBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        const error = new Error('Evidence file exceeds the permitted download size.')
        error.code = 'CANVAS_EVIDENCE_TOO_LARGE'
        throw error
      }

      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks, downloadedBytes)
}

export default defineEventHandler(async (event) => {
  // Never allow this endpoint in Student View, including stale cookies.
  if (getCookie(event, STUDENT_VIEW_COOKIE)) {
    fail(403, 'Canvas feedback is unavailable in Student View')
  }

  const authenticatedClient = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, authenticatedClient)

  if (context.isStudentView || !context.student?.id) {
    fail(403, 'Canvas feedback is available only to the authenticated student')
  }

  const student = context.student
  const service = serverSupabaseServiceRole(event)

  const attemptId = getRouterParam(event, 'attemptId')

  if (
    typeof attemptId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptId)
  ) {
    fail(400, 'A valid submission attempt ID is required')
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
    console.error('Student reflection eligibility lookup failed:', finalProjectError)
    fail(500, 'Unable to verify Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'Your Final Project assessment has not been activated')
  }

  // Resolve the Canvas identity only through the verified server-side link.
  const { data: identityLink, error: identityError } = await service
    .from('canvas_student_identity_links')
    .select('canvas_student_id, verified_email')
    .eq('sis_student_id', student.id)
    .maybeSingle()

  if (identityError) {
    console.error('Student reflection identity lookup failed:', identityError)
    fail(500, 'Unable to verify your linked Canvas account')
  }

  if (!identityLink) {
    fail(403, 'Connect your Canvas account before requesting feedback')
  }

  const { data: linkedCanvasStudent, error: linkedStudentError } = await service
    .from('canvas_students')
    .select('canvas_user_id')
    .eq('id', identityLink.canvas_student_id)
    .single()

  if (linkedStudentError || !linkedCanvasStudent?.canvas_user_id) {
    console.error('Student reflection Canvas account lookup failed:', linkedStudentError)
    fail(500, 'Unable to resolve your linked Canvas account')
  }

  // The attempt query is constrained to the linked internal Canvas student UUID.
  const { data: attempt, error: attemptError } = await service
    .from('canvas_submission_attempts')
    .select(`
      id, canvas_course_id, canvas_assignment_id, canvas_student_id,
      attempt, submitted_at, body, url, attachments
    `)
    .eq('id', attemptId)
    .eq('canvas_student_id', identityLink.canvas_student_id)
    .maybeSingle()

  if (attemptError) {
    console.error('Student reflection attempt lookup failed:', attemptError)
    fail(500, 'Unable to load your submission attempt')
  }

  if (!attempt) {
    // Do not reveal whether another student's attempt ID exists.
    fail(404, 'This submission attempt was not found in your account')
  }

  // Verify the course is enabled for the Bachelor student feature.
  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    console.error('Student reflection course lookup failed:', courseError)
    fail(500, 'Unable to verify Canvas course configuration')
  }

  if (!courseConfig) {
    fail(403, 'This Canvas course is not enabled for student feedback')
  }

  // Only assignments explicitly selected by the administrator are eligible.
  const { data: selectedAssignment, error: selectedError } = await service
    .from('canvas_assessment_assignments')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .eq('is_assessment', true)
    .maybeSingle()

  if (selectedError) {
    console.error('Student reflection assignment configuration lookup failed:', selectedError)
    fail(500, 'Unable to verify assessment assignment configuration')
  }

  if (!selectedAssignment) {
    fail(403, 'This assignment is not enabled for student feedback')
  }

  // Revalidate the Canvas identity and enrollment against the live Canvas API.
  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(linkedCanvasStudent.canvas_user_id),
      listUserEnrollments(linkedCanvasStudent.canvas_user_id),
    ])
  } catch (error) {
    console.error('Student reflection live Canvas verification failed:', {
      statusCode: error?.statusCode,
      message: error?.message,
    })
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
    fail(403, 'Your Canvas account email no longer matches your verified SIS identity')
  }

  if (!hasActiveStudentEnrollment(enrollments, attempt.canvas_course_id)) {
    fail(403, 'Your Canvas account does not have an active student enrollment in this course')
  }

  const { data: assignment, error: assignmentError } = await service
    .from('canvas_assignments')
    .select('name, description')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .maybeSingle()

  if (assignmentError) {
    console.error('Student reflection assignment lookup failed:', assignmentError)
    fail(500, 'Unable to load assignment instructions')
  }

  if (!assignment) {
    fail(404, 'The Canvas assignment details are not available in SIS yet')
  }

  // Extract only this attempt's archived attachments.
  let evidence

  try {
    evidence = await extractCanvasSubmissionEvidence({
      attachments: Array.isArray(attempt.attachments) ? attempt.attachments : [],
      downloadFile: (storagePath, { maxBytes }) =>
        downloadPrivateEvidence(service, storagePath, attempt, maxBytes),
    })
  } catch (error) {
    console.error('Student reflection evidence extraction failed:', error)
    fail(502, 'Unable to securely read the archived submission attachments')
  }

  // Atomically claim the student's five-minute AI request cooldown.
  // This is shared across attempts and application workers.
  const { data: cooldownData, error: cooldownError } = await service.rpc(
    'claim_canvas_student_reflection_cooldown',
    {
      p_sis_student_id: student.id,
      p_cooldown_seconds: 300,
    },
  )

  if (cooldownError) {
    console.error('Student reflection cooldown claim failed:', cooldownError)
    fail(503, 'Feedback requests are temporarily unavailable. Please try again later.')
  }

  const cooldown = Array.isArray(cooldownData)
    ? cooldownData[0]
    : cooldownData

  if (!cooldown || cooldown.allowed !== true) {
    const retryAfter = Math.max(
      1,
      Number(cooldown?.retry_after_seconds) || 300,
    )

    setResponseHeader(event, 'Retry-After', String(retryAfter))

    throw createError({
      statusCode: 429,
      statusMessage: `Please wait ${retryAfter} seconds before requesting more feedback.`,
    })
  }

  const config = useRuntimeConfig(event)

  let result

  try {
    result = await requestCanvasStudentReflection({
      apiKey: config.openaiApiKey,
      model: config.openaiModel || 'gpt-6.2-sol',
      assignment: {
        name: assignment.name,
        descriptionText: canvasHtmlToText(assignment.description),
      },
      attempt,
      evidenceText: evidence.text,
      evidenceFiles: evidence.files,
    })
  } catch (error) {
    console.error('Student reflection AI request failed:', {
      message: error?.message,
      status: error?.status,
      retryable: error?.retryable,
    })

    if (error?.retryable === false && !config.openaiApiKey) {
      fail(503, 'Student feedback is not configured on the server')
    }

    fail(502, 'Unable to generate feedback at this time. Please try again later.')
  }

  // Return only formative feedback and safe extraction metadata.
  // No grades, rubric results, Examiner reviews, or private grading records.
  return {
    success: true,
    assignment: {
      canvasAssignmentId: attempt.canvas_assignment_id,
      name: assignment.name,
    },
    attempt: {
      id: attempt.id,
      number: attempt.attempt,
      submittedAt: attempt.submitted_at,
    },
    feedback: result.feedback,
    evidence: {
      extractedFileCount: evidence.extractedFileCount,
      unreadableFileCount: evidence.unreadableFileCount,
      files: evidence.files.map(({ filename, content_type, status, message }) => ({
        filename,
        contentType: content_type,
        status,
        message,
      })),
    },
    generatedAt: new Date().toISOString(),
  }
})
