import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAttempt } from '~/server/utils/canvasAssessmentAccess'

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  const attemptId = getRouterParam(event, 'attemptId')
  const { examiner, attempt } = await requireCanvasAssessmentAttempt(event, supabase, attemptId)
  const body = await readBody(event)
  const resultId = String(body?.gradingResultId || '')
  const status = body?.status ?? 'draft'
  if (!['draft', 'approved'].includes(status)) {
    throw createError({ statusCode: 400, statusMessage: 'Status must be draft or approved.' })
  }
  const score = body?.score === null || body?.score === '' || body?.score === undefined
    ? null
    : Number(body.score)
  const grade = body?.grade == null ? null : String(body.grade).trim()
  const feedback = body?.feedback == null ? null : String(body.feedback)

  if (!resultId) throw createError({ statusCode: 400, statusMessage: 'gradingResultId is required.' })
  if (score !== null && (!Number.isFinite(score) || score < 0)) {
    throw createError({ statusCode: 400, statusMessage: 'Score must be a non-negative number.' })
  }
  if (status === 'approved' && score === null && !grade) {
    throw createError({ statusCode: 400, statusMessage: 'Enter an approved score or grade before approving.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data: result, error: resultError } = await service
    .from('canvas_ai_grading_results')
    .select('id, submission_attempt_id, job_id')
    .eq('id', resultId)
    .maybeSingle()
  if (resultError) throw createError({ statusCode: 500, statusMessage: resultError.message })
  if (!result || result.submission_attempt_id !== attempt.id) {
    throw createError({ statusCode: 404, statusMessage: 'AI grading result not found for this attempt.' })
  }

  const { data: gradingJob, error: gradingJobError } = await service
    .from('canvas_ai_grading_jobs')
    .select('id, status, submission_attempt_id')
    .eq('id', result.job_id)
    .maybeSingle()

  if (gradingJobError) {
    throw createError({ statusCode: 500, statusMessage: gradingJobError.message })
  }

  if (
    !gradingJob ||
    gradingJob.submission_attempt_id !== attempt.id ||
    gradingJob.status !== 'completed'
  ) {
    throw createError({
      statusCode: 409,
      statusMessage: 'The AI grading job must complete successfully before an Examiner review can be saved.',
    })
  }

  if (score !== null) {
    const { data: assignment, error: assignmentError } = await service
      .from('canvas_assignments')
      .select('points_possible')
      .eq('canvas_course_id', attempt.canvas_course_id)
      .eq('canvas_assignment_id', attempt.canvas_assignment_id)
      .maybeSingle()

    if (assignmentError) {
      throw createError({ statusCode: 500, statusMessage: assignmentError.message })
    }
    const maximum = Number(assignment?.points_possible)
    if (!assignment || assignment.points_possible === null || !Number.isFinite(maximum) || maximum < 0) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The Canvas assignment maximum score is unavailable. A numeric score cannot be saved until it is verified.',
      })
    }
    if (score > maximum) {
      throw createError({ statusCode: 400, statusMessage: `Score cannot exceed ${maximum} points.` })
    }
  }

  const { data: reviewResult, error } = await service.rpc(
    'create_canvas_examiner_review',
    {
      p_grading_result_id: resultId,
      p_submission_attempt_id: attempt.id,
      p_examiner_id: examiner.id,
      p_status: status,
      p_review_score: score,
      p_review_grade: grade,
      p_examiner_feedback: feedback,
    },
  )

  if (error) {
    const statusCode = error.code === '55000'
      ? 409
      : error.code === '22023'
        ? 400
        : error.code === 'P0002'
          ? 404
          : 500

    throw createError({
      statusCode,
      statusMessage: error.message || 'Could not save Examiner review.',
    })
  }

  const review = reviewResult?.review

  if (!review) {
    throw createError({
      statusCode: 500,
      statusMessage: 'The Examiner review was not returned by the database.',
    })
  }

  return {
    data: review,
    message: status === 'approved'
      ? `Approved by ${examiner.email}. This grade has not yet been published to Canvas.`
      : 'Examiner review saved as a draft.',
  }
})
