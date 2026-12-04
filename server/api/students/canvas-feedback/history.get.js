import { createError, getCookie, getQuery } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { resolveStudentViewContext, STUDENT_VIEW_COOKIE } from '~/server/utils/studentView'
import {
  getCanvasUserProfile,
  listUserEnrollments,
} from '~/server/utils/canvasApi'
import {
  hasActiveStudentEnrollment,
  normalizeIdentityEmail,
  parsePositiveCanvasId,
} from '~/server/utils/canvasStudentFeedbackPolicy'

const EVIDENCE_BUCKET = 'canvas-submission-evidence'
const SIGNED_URL_SECONDS = 300

function fail(statusCode, statusMessage) {
  throw createError({ statusCode, statusMessage })
}

function safeAttachmentPrefix(courseId, assignmentId, canvasStudentId, attempt) {
  return `${courseId}/${assignmentId}/${canvasStudentId}/${attempt}/`
}

// Convert Canvas assignment HTML to display-safe plain text.
// The student UI must render this as text, never with v-html.
function canvasHtmlToText(value) {
  if (typeof value !== 'string' || !value) return null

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
    .trim() || null
}

async function getStudentAttempts(service, courseId, assignmentIds, canvasStudentId) {
  const attempts = []
  const pageSize = 1000

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await service
      .from('canvas_submission_attempts')
      .select(`
        id, canvas_course_id, canvas_assignment_id, canvas_student_id,
        attempt, is_latest, submission_type, submitted_at, body, url,
        attachments, captured_at
      `)
      .eq('canvas_course_id', courseId)
      .eq('canvas_student_id', canvasStudentId)
      .in('canvas_assignment_id', assignmentIds)
      .order('canvas_assignment_id', { ascending: true })
      .order('attempt', { ascending: true })
      .range(offset, offset + pageSize - 1)

    if (error) {
      console.error('Canvas student feedback history lookup failed:', error)
      fail(500, 'Unable to load your Canvas submission history')
    }

    attempts.push(...(data || []))
    if (!data || data.length < pageSize) break
  }

  return attempts
}

async function signStudentAttachments(service, attempt, courseId, canvasStudentId) {
  const prefix = safeAttachmentPrefix(
    courseId,
    attempt.canvas_assignment_id,
    canvasStudentId,
    attempt.attempt,
  )

  const result = []

  for (const file of Array.isArray(attempt.attachments) ? attempt.attachments : []) {
    const item = {
      filename: file.filename || file.display_name || 'Attachment',
      displayName: file.display_name || file.filename || 'Attachment',
      contentType: file.content_type || null,
      size: Number(file.size) || null,
      downloadStatus: file.download_status || 'metadata_only',
      url: null,
    }

    // Only sign paths belonging to this exact student's exact attempt.
    if (
      file.download_status === 'archived' &&
      typeof file.storage_path === 'string' &&
      file.storage_path.startsWith(prefix)
    ) {
      const { data, error } = await service.storage
        .from(EVIDENCE_BUCKET)
        .createSignedUrl(file.storage_path, SIGNED_URL_SECONDS)

      if (error) {
        console.error('Canvas feedback attachment signing failed:', error)
        item.downloadStatus = 'temporarily_unavailable'
      } else {
        item.url = data?.signedUrl || null
        item.downloadStatus = item.url ? 'available' : 'temporarily_unavailable'
      }
    }

    result.push(item)
  }

  return result
}

// GET /api/students/canvas-feedback/history?courseId=123
export default defineEventHandler(async (event) => {
  // Student View is prohibited, including stale cookies.
  if (getCookie(event, STUDENT_VIEW_COOKIE)) {
    fail(403, 'Canvas Assessment Feedback is unavailable in Student View')
  }

  const authenticatedClient = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, authenticatedClient)

  if (context.isStudentView) {
    fail(403, 'Canvas Assessment Feedback is unavailable in Student View')
  }

  const student = context.student
  const service = serverSupabaseServiceRole(event)
  const courseId = parsePositiveCanvasId(getQuery(event).courseId)

  if (!courseId) {
    fail(400, 'A valid Canvas Course ID is required')
  }

  // The existing admin-managed Final Project assignment is the eligibility source.
  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', student.id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    console.error('Canvas feedback eligibility check failed:', finalProjectError)
    fail(500, 'Unable to verify Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'Your Final Project assessment has not been activated')
  }

  // Only enabled Bachelor courses may be used by this student feature.
  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', courseId)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    console.error('Canvas feedback course check failed:', courseError)
    fail(500, 'Unable to verify Canvas course configuration')
  }

  if (!courseConfig) {
    fail(403, 'This Canvas course is not enabled for Bachelor assessment feedback')
  }

  // Resolve the Canvas identity exclusively through the verified server-side link.
  const { data: identityLink, error: identityError } = await service
    .from('canvas_student_identity_links')
    .select('canvas_student_id, verified_email')
    .eq('sis_student_id', student.id)
    .maybeSingle()

  if (identityError) {
    console.error('Canvas feedback identity lookup failed:', identityError)
    fail(500, 'Unable to verify your linked Canvas account')
  }

  if (!identityLink) {
    fail(403, 'Connect your Canvas account before viewing submission history')
  }

  // Resolve the linked Canvas numeric ID once, then verify live profile
  // and enrollment using the server-side Canvas integration credential.
  const { data: linkedCanvasStudent, error: linkedCanvasStudentError } = await service
    .from('canvas_students')
    .select('canvas_user_id')
    .eq('id', identityLink.canvas_student_id)
    .single()

  if (linkedCanvasStudentError || !linkedCanvasStudent?.canvas_user_id) {
    console.error('Canvas feedback linked student lookup failed:', linkedCanvasStudentError)
    fail(500, 'Unable to resolve your linked Canvas account')
  }

  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(linkedCanvasStudent.canvas_user_id),
      listUserEnrollments(linkedCanvasStudent.canvas_user_id),
    ])
  } catch (error) {
    console.error('Canvas feedback live verification failed:', {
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
    fail(403, 'Your Canvas account email no longer matches your verified SIS identity. Contact an administrator.')
  }

  if (!hasActiveStudentEnrollment(enrollments, courseId)) {
    fail(403, 'Your Canvas account does not have an active student enrollment in this course')
  }

  const { data: selectedAssignments, error: selectedError } = await service
    .from('canvas_assessment_assignments')
    .select('canvas_assignment_id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', courseId)
    .eq('is_assessment', true)

  if (selectedError) {
    console.error('Canvas feedback selected assignments lookup failed:', selectedError)
    fail(500, 'Unable to load the selected assessment assignments')
  }

  const assignmentIds = [...new Set(
    (selectedAssignments || [])
      .map((row) => Number(row.canvas_assignment_id))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  )]

  if (!assignmentIds.length) {
    return { courseId, assignments: [] }
  }

  const { data: assignmentRows, error: assignmentError } = await service
    .from('canvas_assignments')
    .select('canvas_assignment_id, name, description, due_at, points_possible, synced_at')
    .eq('canvas_course_id', courseId)
    .in('canvas_assignment_id', assignmentIds)
    .order('name', { ascending: true })

  if (assignmentError) {
    console.error('Canvas feedback assignment details lookup failed:', assignmentError)
    fail(500, 'Unable to load assessment assignment details')
  }

  const attempts = await getStudentAttempts(
    service,
    courseId,
    assignmentIds,
    identityLink.canvas_student_id,
  )

  const attemptsByAssignment = new Map()

  for (const attempt of attempts) {
    const attachments = await signStudentAttachments(
      service,
      attempt,
      courseId,
      identityLink.canvas_student_id,
    )

    const safeAttempt = {
      id: attempt.id,
      attempt: attempt.attempt,
      isLatest: Boolean(attempt.is_latest),
      submissionType: attempt.submission_type,
      submittedAt: attempt.submitted_at,
      body: attempt.body,
      url: attempt.url,
      capturedAt: attempt.captured_at,
      attachments,
    }

    const key = Number(attempt.canvas_assignment_id)
    if (!attemptsByAssignment.has(key)) attemptsByAssignment.set(key, [])
    attemptsByAssignment.get(key).push(safeAttempt)
  }

  return {
    courseId,
    assignments: (assignmentRows || []).map((assignment) => {
      const assignmentAttempts =
        attemptsByAssignment.get(Number(assignment.canvas_assignment_id)) || []

      const latestAttemptCapturedAt = assignmentAttempts.reduce(
        (latest, attempt) => {
          if (!attempt.capturedAt) return latest
          if (!latest || new Date(attempt.capturedAt) > new Date(latest)) {
            return attempt.capturedAt
          }
          return latest
        },
        null,
      )

      return {
        canvasAssignmentId: assignment.canvas_assignment_id,
        name: assignment.name,
        description: canvasHtmlToText(assignment.description),
        dueAt: assignment.due_at,
        pointsPossible: assignment.points_possible,
        assignmentSyncedAt: assignment.synced_at,
        latestAttemptCapturedAt,
        attempts: assignmentAttempts,
      }
    }),
  }
})
