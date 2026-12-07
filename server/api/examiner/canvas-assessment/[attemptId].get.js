import { isCanvasEvidencePathForAttempt } from '~/server/utils/canvasEvidencePath'
import { createError } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAttempt } from '~/server/utils/canvasAssessmentAccess'

function canvasDescriptionText(value) {
  return String(value || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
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
      .eq('submission_attempt_id', attempt.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    service.from('canvas_examiner_reviews').select('id, grading_result_id, status, review_score, review_grade, approved_score, approved_grade, examiner_feedback, approved_at, created_at, examiner_criteria')
      .eq('submission_attempt_id', attempt.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    service.from('canvas_examiner_reviews')
      .select('id, grading_result_id, status, review_score, review_grade, approved_score, approved_grade, examiner_feedback, approved_at, created_at, examiner_criteria')
      .eq('submission_attempt_id', attempt.id)
      .eq('status', 'approved')
      .order('approved_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])
  for (const result of [
    courseResult,
    assignmentResult,
    jobsResult,
    reviewResult,
    approvedReviewResult,
  ]) {
    if (result.error) throw createError({ statusCode: 500, statusMessage: result.error.message })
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
      .eq('job_id', jobsResult.data.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (error) throw createError({ statusCode: 500, statusMessage: error.message })
    latestResult = data
  }

  // Use the exact rubric version associated with this AI grading result.
  // A null rubric_version_id means this result was graded rubric-free.
  let rubricSnapshot = null
  if (latestResult?.rubric_version_id) {
    const { data, error } = await service.from('canvas_assignment_rubric_versions')
      .select('id, version_hash, rubric, rubric_settings, captured_at')
      .eq('id', latestResult.rubric_version_id)
      .eq('canvas_course_id', attempt.canvas_course_id)
      .eq('canvas_assignment_id', attempt.canvas_assignment_id)
      .maybeSingle()

    if (error) {
      throw createError({ statusCode: 500, statusMessage: error.message })
    }

    if (!data) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The exact Canvas rubric version used for this AI grading result is unavailable. Re-sync the rubric and generate a new AI grading result.',
      })
    }

    rubricSnapshot = data
  }

  const attachments = []
  for (const file of attempt.attachments || []) {
    let downloadUrl = null
    let downloadStatus = file.download_status
    if (file.storage_path && file.download_status === 'archived') {
      if (!isCanvasEvidencePathForAttempt(file.storage_path, attempt)) {
        downloadStatus = 'invalid_storage_path'
      } else {
        const { data, error } = await service.storage.from('canvas-submission-evidence')
          .createSignedUrl(file.storage_path, 300)
        if (!error) downloadUrl = data?.signedUrl || null
        else downloadStatus = 'download_error'
      }
    }
    attachments.push({
      ...file,
      download_status: downloadStatus,
      downloadUrl,
    })
  }

  return {
    data: {
      scope,
      attempt: { ...attempt, attachments },
      student: attempt.canvas_students || null,
      course: courseResult.data || null,
      assignment: assignmentResult.data
        ? { ...assignmentResult.data, descriptionText: canvasDescriptionText(assignmentResult.data.description) }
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
