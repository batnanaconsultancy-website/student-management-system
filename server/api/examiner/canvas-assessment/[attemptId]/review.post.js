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
  if (!resultId) {
    throw createError({ statusCode: 400, statusMessage: 'gradingResultId is required.' })
  }

  const grade = body?.grade == null ? null : String(body.grade).trim()
  const feedback = body?.feedback == null ? null : String(body.feedback)

  const service = await serverSupabaseServiceRole(event)
  const { data: result, error: resultError } = await service
    .from('canvas_ai_grading_results')
    .select('id, submission_attempt_id, job_id, criterion_feedback')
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

  const sourceCriteria = Array.isArray(result.criterion_feedback)
    ? result.criterion_feedback
    : []
  const hasCriteria = sourceCriteria.length > 0
  let criterionReviews = null
  let score = body?.score === null || body?.score === '' || body?.score === undefined
    ? null
    : Number(body.score)

  if (hasCriteria) {
    if (!Array.isArray(body?.criterionReviews) || body.criterionReviews.length !== sourceCriteria.length) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Review every assessment criterion before saving.',
      })
    }

    const submittedIds = body.criterionReviews.map((item) => String(item?.criterion_id || ''))
    if (submittedIds.some((id) => !id) || new Set(submittedIds).size !== sourceCriteria.length) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Each assessment criterion must be included exactly once.',
      })
    }

    let total = 0
    criterionReviews = sourceCriteria.map((criterion) => {
      const submitted = body.criterionReviews.find(
        (item) => String(item?.criterion_id || '') === String(criterion.criterion_id),
      )
      if (!submitted) {
        throw createError({ statusCode: 400, statusMessage: 'An assessment criterion is missing.' })
      }

      const rawScore = submitted.score
      if (
        rawScore === null ||
        rawScore === undefined ||
        (typeof rawScore === 'string' && rawScore.trim() === '')
      ) {
        throw createError({
          statusCode: 400,
          statusMessage: `Enter a score for "${criterion.criterion_name || 'criterion'}".`,
        })
      }

      const criterionScore = Number(rawScore)
      const maximum = Number(criterion.max_score)
      const criterionFeedback = submitted.feedback == null ? '' : String(submitted.feedback)

      if (
        !Number.isFinite(criterionScore) ||
        !Number.isFinite(maximum) ||
        maximum < 0 ||
        criterionScore < 0 ||
        criterionScore > maximum
      ) {
        throw createError({
          statusCode: 400,
          statusMessage: `Enter a valid score between 0 and ${maximum} for "${criterion.criterion_name || 'criterion'}".`,
        })
      }
      if (criterionFeedback.length > 10000) {
        throw createError({
          statusCode: 400,
          statusMessage: 'Criterion feedback cannot exceed 10000 characters.',
        })
      }

      total += criterionScore
      return {
        criterion_id: criterion.criterion_id,
        score: criterionScore,
        feedback: criterionFeedback,
      }
    })

    score = total
  } else if (Array.isArray(body?.criterionReviews) && body.criterionReviews.length) {
    throw createError({
      statusCode: 400,
      statusMessage: 'This AI result does not contain criteria to review.',
    })
  }

  if (score !== null && (!Number.isFinite(score) || score < 0)) {
    throw createError({ statusCode: 400, statusMessage: 'Score must be a non-negative number.' })
  }
  if (status === 'approved' && score === null && !grade) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Enter an approved score or grade before approving.',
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
      p_criterion_reviews: criterionReviews,
    },
  )

  if (error) {
    const statusCode = error.code === '55000'
      ? 409
      : error.code === '22023'
        ? 400
        : error.code === 'P0002'
          ? 404
          : error.code === '42501'
            ? 403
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
