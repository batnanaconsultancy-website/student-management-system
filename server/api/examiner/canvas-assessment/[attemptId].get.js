import { isCanvasEvidencePathForAttempt } from '~/server/utils/canvasEvidencePath'
import { createError } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAttempt } from '~/server/utils/canvasAssessmentAccess'

function canvasDescriptionText(value) {
  const namedEntities = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
    ndash: '–',
    mdash: '—',
    hellip: '…',
    bull: '•',
    copy: '©',
    reg: '®',
    trade: '™',
  }

  return String(value || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/(ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (entity, code) => {
      if (code[0] === '#') {
        const hex = code[1]?.toLowerCase() === 'x'
        const number = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10)
        if (!Number.isFinite(number) || number <= 0 || number > 0x10ffff) return ' '
        try {
          return String.fromCodePoint(number)
        } catch {
          return ' '
        }
      }
      return namedEntities[code.toLowerCase()] ?? entity
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  const attemptId = getRouterParam(event, 'attemptId')
  const { attempt, scope } = await requireCanvasAssessmentAttempt(event, supabase, attemptId)
  const service = await serverSupabaseServiceRole(event)

  const [
    courseResult,
    assignmentResult,
    jobsResult,
    reviewResult,
    approvedReviewResult,
  ] = await Promise.all([
    supabase.from('canvas_courses').select('name, course_code')
      .eq('canvas_course_id', attempt.canvas_course_id).maybeSingle(),
    supabase.from('canvas_assignments').select('name, description, points_possible, due_at')
      .eq('canvas_course_id', attempt.canvas_course_id)
      .eq('canvas_assignment_id', attempt.canvas_assignment_id).maybeSingle(),
    service.from('canvas_ai_grading_jobs').select('id, status, attempts, last_error, created_at')
      .eq('submission_attempt_id', attempt.id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    service.from('canvas_examiner_reviews')
      .select('id, grading_result_id, status, review_score, review_grade, approved_score, approved_grade, examiner_feedback, examiner_criteria, criterion_reviews, approved_at, created_at')
      .eq('submission_attempt_id', attempt.id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    service.from('canvas_examiner_reviews')
      .select('id, grading_result_id, status, review_score, review_grade, approved_score, approved_grade, examiner_feedback, examiner_criteria, criterion_reviews, approved_at, created_at')
      .eq('submission_attempt_id', attempt.id)
      .eq('status', 'approved')
      .order('approved_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1).maybeSingle(),
  ])

  for (const result of [
    courseResult,
    assignmentResult,
    jobsResult,
    reviewResult,
    approvedReviewResult,
  ]) {
    if (result.error) {
      throw createError({ statusCode: 500, statusMessage: result.error.message })
    }
  }

  let latestPublishJob = null
  if (approvedReviewResult.data?.id) {
    const { data, error } = await service.from('canvas_grade_publish_jobs')
      .select('id, status, last_error, created_at, audit_logged_at, audit_error')
      .eq('review_id', approvedReviewResult.data.id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (error) throw createError({ statusCode: 500, statusMessage: error.message })
    latestPublishJob = data
  }

  let latestResult = null
  if (jobsResult.data?.id) {
    const { data, error } = await service.from('canvas_ai_grading_results')
      .select('id, provider, model, rubric_version_id, suggested_score, suggested_grade, criterion_feedback, overall_feedback, rationale, raw_response, created_at')
      .eq('job_id', jobsResult.data.id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (error) throw createError({ statusCode: 500, statusMessage: error.message })
    latestResult = data
  }

  // Return the exact rubric snapshot used by this AI result. A null version
  // means rubric-free grading, where generated criteria are in raw_response.
  let rubricSnapshot = null
  if (latestResult?.rubric_version_id) {
    const { data, error } = await service.from('canvas_assignment_rubric_versions')
      .select('id, version_hash, rubric, rubric_settings, captured_at')
      .eq('id', latestResult.rubric_version_id)
      .eq('canvas_course_id', attempt.canvas_course_id)
      .eq('canvas_assignment_id', attempt.canvas_assignment_id)
      .maybeSingle()

    if (error) throw createError({ statusCode: 500, statusMessage: error.message })
    if (!data) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The exact Canvas rubric version used for this AI grading result is unavailable. Re-sync the rubric and generate a new AI grading result.',
      })
    }
    rubricSnapshot = data
  }

  // Attachment access is handled by the authenticated attachment endpoint.
  // Never expose storage paths as public or signed download URLs here.
  const attachments = (attempt.attachments || []).map((file) => ({
    ...file,
    download_status: file.storage_path && file.download_status === 'archived'
      ? (isCanvasEvidencePathForAttempt(file.storage_path, attempt)
          ? 'archived'
          : 'invalid_storage_path')
      : file.download_status,
  }))

  return {
    data: {
      scope,
      attempt: {
        ...attempt,
        bodyText: canvasDescriptionText(attempt.body),
        attachments,
      },
      student: attempt.canvas_students || null,
      course: courseResult.data || null,
      assignment: assignmentResult.data
        ? {
            ...assignmentResult.data,
            descriptionText: canvasDescriptionText(assignmentResult.data.description),
          }
        : null,
      rubric: rubricSnapshot,
      latestJob: jobsResult.data || null,
      latestResult,
      latestReview: reviewResult.data || null,
      latestApprovedReview: approvedReviewResult.data || null,
      latestPublishJob,
    },
  }
})
