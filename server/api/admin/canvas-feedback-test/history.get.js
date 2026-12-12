import { createError, getQuery, setResponseHeader } from 'h3'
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
  parsePositiveCanvasId,
} from '~/server/utils/canvasStudentFeedbackPolicy'
import { isCanvasEvidencePathForAttempt } from '~/server/utils/canvasEvidencePath'

const EVIDENCE_BUCKET = 'canvas-submission-evidence'
const SIGNED_URL_SECONDS = 300

function fail(statusCode, statusMessage) {
  throw createError({ statusCode, statusMessage })
}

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

async function getAttempts(service, session, assignmentIds) {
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
      .eq('canvas_course_id', session.canvas_course_id)
      .eq('canvas_student_id', session.canvas_student_id)
      .in('canvas_assignment_id', assignmentIds)
      .order('canvas_assignment_id', { ascending: true })
      .order('attempt', { ascending: true })
      .range(offset, offset + pageSize - 1)

    if (error) {
      console.error('Admin Canvas feedback history lookup failed:', error)
      fail(500, 'Unable to load this student’s Canvas submission history')
    }

    attempts.push(...(data || []))
    if (!data || data.length < pageSize) break
  }

  return attempts
}

async function signAttachments(service, attempt) {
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

    if (
      file.download_status === 'archived' &&
      typeof file.storage_path === 'string' &&
      isCanvasEvidencePathForAttempt(file.storage_path, attempt)
    ) {
      const { data, error } = await service.storage
        .from(EVIDENCE_BUCKET)
        .createSignedUrl(file.storage_path, SIGNED_URL_SECONDS)

      if (error) {
        console.error('Admin Canvas feedback attachment signing failed:', error)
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

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  setResponseHeader(event, 'Pragma', 'no-cache')

  const { service, session } =
    await requireCanvasFeedbackAdminTestSession(event)

  const requestedCourseId = getQuery(event).courseId
    ? parsePositiveCanvasId(getQuery(event).courseId)
    : session.canvas_course_id

  if (!requestedCourseId || requestedCourseId !== Number(session.canvas_course_id)) {
    fail(403, 'The requested course is outside this administrator test session')
  }

  const { data: finalProject, error: finalProjectError } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', session.student_id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (finalProjectError) {
    console.error('Admin test Final Project eligibility lookup failed:', finalProjectError)
    fail(500, 'Unable to verify the student’s Final Project eligibility')
  }

  if (!finalProject) {
    fail(403, 'This student’s Final Project assessment is no longer active')
  }

  const { data: courseConfig, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', session.canvas_course_id)
    .eq('is_enabled', true)
    .maybeSingle()

  if (courseError) {
    console.error('Admin test Canvas course lookup failed:', courseError)
    fail(500, 'Unable to verify Canvas course configuration')
  }

  if (!courseConfig) {
    fail(403, 'This Canvas course is no longer enabled for Bachelor assessment feedback')
  }

  let profile
  let enrollments

  try {
    [profile, enrollments] = await Promise.all([
      getCanvasUserProfile(session.canvas_user_id),
      listUserEnrollments(session.canvas_user_id),
    ])
  } catch (error) {
    console.error('Admin test live Canvas verification failed:', {
      statusCode: error?.statusCode,
      message: error?.message,
    })
    fail(502, 'Canvas verification is temporarily unavailable')
  }

  if (
    normalizeIdentityEmail(profile?.primary_email) !==
    normalizeIdentityEmail(session.student_email)
  ) {
    fail(403, 'The live Canvas primary email no longer matches the tested SIS student')
  }

  if (!hasActiveStudentEnrollment(enrollments, session.canvas_course_id)) {
    fail(403, 'The Canvas account no longer has an active student enrollment in this course')
  }

  const { data: selectedAssignments, error: selectedError } = await service
    .from('canvas_assessment_assignments')
    .select('canvas_assignment_id')
    .eq('scope', 'canvas_bachelor')
    .eq('canvas_course_id', session.canvas_course_id)
    .eq('is_assessment', true)

  if (selectedError) {
    console.error('Admin test selected assignments lookup failed:', selectedError)
    fail(500, 'Unable to load selected assessment assignments')
  }

  const assignmentIds = [...new Set(
    (selectedAssignments || [])
      .map((row) => Number(row.canvas_assignment_id))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  )]

  if (!assignmentIds.length) {
    return {
      courseId: session.canvas_course_id,
      assignments: [],
    }
  }

  const { data: assignmentRows, error: assignmentError } = await service
    .from('canvas_assignments')
    .select('canvas_assignment_id, name, description, due_at, points_possible, synced_at')
    .eq('canvas_course_id', session.canvas_course_id)
    .in('canvas_assignment_id', assignmentIds)
    .order('name', { ascending: true })

  if (assignmentError) {
    console.error('Admin test assignment details lookup failed:', assignmentError)
    fail(500, 'Unable to load assessment assignment details')
  }

  const { data: rubricRows, error: rubricError } = await service
    .from('canvas_assignment_rubric_versions')
    .select('canvas_assignment_id, rubric, rubric_settings, captured_at')
    .eq('canvas_course_id', session.canvas_course_id)
    .in('canvas_assignment_id', assignmentIds)
    .order('captured_at', { ascending: false })

  if (rubricError) {
    console.error('Admin Canvas feedback rubric lookup failed:', rubricError)
    fail(500, 'Unable to load synchronized Canvas rubrics')
  }

  // The query is newest-first. Keep only the latest captured snapshot
  // for each selected assignment in this course.
  const rubricByAssignment = new Map()

  for (const row of rubricRows || []) {
    const key = Number(row.canvas_assignment_id)
    if (!rubricByAssignment.has(key)) {
      rubricByAssignment.set(key, {
        title: row.rubric_settings?.title || null,
        pointsPossible: row.rubric_settings?.points_possible ?? null,
        hidePoints: row.rubric_settings?.hide_points === true,
        capturedAt: row.captured_at,
        criteria: Array.isArray(row.rubric) ? row.rubric : [],
      })
    }
  }

  const attempts = await getAttempts(service, session, assignmentIds)
  const attemptsByAssignment = new Map()

  for (const attempt of attempts) {
    const attachments = await signAttachments(service, attempt)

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
    courseId: session.canvas_course_id,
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
        rubric: rubricByAssignment.get(Number(assignment.canvas_assignment_id)) || null,
        assignmentSyncedAt: assignment.synced_at,
        latestAttemptCapturedAt,
        attempts: assignmentAttempts,
      }
    }),
  }
})
