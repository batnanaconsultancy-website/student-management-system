import {
  createError,
  getRouterParam,
  setResponseHeader,
} from 'h3'
import {
  requireCanvasFeedbackAdminTestSession,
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
import { extractCanvasSubmissionEvidence } from '~/server/utils/canvasEvidenceExtractor'
import { requestCanvasStudentReflection } from '~/server/utils/canvasStudentReflection'

const EVIDENCE_BUCKET = 'canvas-submission-evidence'
const MAX_EVIDENCE_FILE_BYTES = 40 * 1024 * 1024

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
  setResponseHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  setResponseHeader(event, 'Pragma', 'no-cache')

  const { service, session } =
    await requireCanvasFeedbackAdminTestSession(event)

  const attemptId = getRouterParam(event, 'attemptId')

  if (
    typeof attemptId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptId)
  ) {
    fail(400, 'A valid submission attempt ID is required')
  }

  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', session.student_id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    console.error('Admin test reflection eligibility lookup failed:', finalProjectError)
    fail(500, 'Unable to verify the student’s Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'This student’s Final Project assessment is no longer active')
  }

  // Attempt ownership is bound to both the test session's Canvas student
  // UUID and the one course selected when the session was created.
  const { data: attempt, error: attemptError } = await service
    .from('canvas_submission_attempts')
    .select(`
      id, canvas_course_id, canvas_assignment_id, canvas_student_id,
      attempt, submitted_at, body, url, attachments
    `)
    .eq('id', attemptId)
    .eq('canvas_student_id', session.canvas_student_id)
    .eq('canvas_course_id', session.canvas_course_id)
    .maybeSingle()

  if (attemptError) {
    console.error('Admin test reflection attempt lookup failed:', attemptError)
    fail(500, 'Unable to load this submission attempt')
  }

  if (!attempt) {
    fail(404, 'This submission attempt was not found in the active test session')
  }

  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', session.canvas_course_id)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    console.error('Admin test reflection course lookup failed:', courseError)
    fail(500, 'Unable to verify Canvas course configuration')
  }

  if (!courseConfig) {
    fail(403, 'This Canvas course is no longer enabled for student feedback')
  }

  const { data: selectedAssignment, error: selectedError } = await service
    .from('canvas_assessment_assignments')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', session.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .eq('is_assessment', true)
    .maybeSingle()

  if (selectedError) {
    console.error('Admin test reflection assignment configuration lookup failed:', selectedError)
    fail(500, 'Unable to verify assessment assignment configuration')
  }

  if (!selectedAssignment) {
    fail(403, 'This assignment is not enabled for student feedback')
  }

  // Recheck the live Canvas account on every reflection request.
  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(session.canvas_user_id),
      listUserEnrollments(session.canvas_user_id),
    ])
  } catch (error) {
    console.error('Admin test reflection Canvas verification failed:', {
      statusCode: error?.statusCode,
      message: error?.message,
    })
    fail(502, 'Canvas verification is temporarily unavailable')
  }

  const canvasEmail = normalizeIdentityEmail(profile?.primary_email)
  const sessionEmail = normalizeIdentityEmail(session.student_email)

  if (!canvasEmail || !sessionEmail || canvasEmail !== sessionEmail) {
    fail(403, 'The live Canvas primary email no longer matches the tested SIS student')
  }

  if (!hasActiveStudentEnrollment(enrollments, session.canvas_course_id)) {
    fail(403, 'The Canvas account no longer has an active student enrollment in this course')
  }

  const { data: assignment, error: assignmentError } = await service
    .from('canvas_assignments')
    .select('name, description')
    .eq('canvas_course_id', session.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .maybeSingle()

  if (assignmentError) {
    console.error('Admin test reflection assignment lookup failed:', assignmentError)
    fail(500, 'Unable to load assignment instructions')
  }

  if (!assignment) {
    fail(404, 'The Canvas assignment details are not available in SIS yet')
  }

  // Separate, short cooldown for this temporary administrator test session.
  // This RPC must be installed by the dedicated admin-test cooldown migration.
  const { data: cooldownData, error: cooldownError } = await service.rpc(
    'claim_canvas_feedback_admin_test_reflection_cooldown',
    {
      p_session_id: session.id,
      p_cooldown_seconds: 30,
    },
  )

  if (cooldownError) {
    console.error('Admin test reflection cooldown claim failed:', cooldownError)
    fail(503, 'Test feedback requests are temporarily unavailable. Confirm that the admin-test cooldown migration has been applied.')
  }

  const cooldown = Array.isArray(cooldownData)
    ? cooldownData[0]
    : cooldownData

  if (!cooldown || cooldown.allowed !== true) {
    const retryAfter = Math.max(
      1,
      Number(cooldown?.retry_after_seconds) || 30,
    )

    setResponseHeader(event, 'Retry-After', String(retryAfter))

    throw createError({
      statusCode: 429,
      statusMessage: `Please wait ${retryAfter} seconds before requesting more test feedback.`,
    })
  }

  let evidence

  try {
    evidence = await extractCanvasSubmissionEvidence({
      attachments: Array.isArray(attempt.attachments) ? attempt.attachments : [],
      downloadFile: (storagePath, { maxBytes }) =>
        downloadPrivateEvidence(
          service,
          storagePath,
          attempt,
          Math.min(maxBytes, MAX_EVIDENCE_FILE_BYTES),
        ),
    })
  } catch (error) {
    console.error('Admin test reflection evidence extraction failed:', error)
    fail(502, 'Unable to securely read the archived submission attachments')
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
      visualEvidence: evidence.visualEvidence,
    })
  } catch (error) {
    console.error('Admin test reflection AI request failed:', {
      message: error?.message,
      status: error?.status,
      retryable: error?.retryable,
    })

    if (error?.retryable === false && !config.openaiApiKey) {
      fail(503, 'Student feedback is not configured on the server')
    }

    fail(502, 'Unable to generate test feedback at this time. Please try again later.')
  }

  // Formative feedback only. No grade, rubric, Examiner review or publishing.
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
