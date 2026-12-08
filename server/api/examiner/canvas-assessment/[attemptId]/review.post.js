import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAttempt } from '~/server/utils/canvasAssessmentAccess'
import { validateCanvasExaminerCriteria } from '~/server/utils/canvasExaminerCriteria'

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

  const score = body?.score === null || body?.score === undefined || body?.score === ''
    ? null
    : Number(body.score)

  if (score === null || !Number.isFinite(score) || score < 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'A finite, non-negative overall score is required for every Examiner review.',
    })
  }

  if (!Array.isArray(body?.criteria) || !body.criteria.length) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Examiner criteria are required. Review every criterion before saving.',
    })
  }

  // Reject null and blank values before numeric coercion. Number(null) and
  // Number('') both become zero, which must not count as an entered score.
  for (const criterion of body.criteria) {
    for (const field of ['score', 'max_score']) {
      const value = criterion?.[field]
      if (
        value === null ||
        value === undefined ||
        (typeof value === 'string' && value.trim() === '')
      ) {
        throw createError({
          statusCode: 400,
          statusMessage: `Every criterion requires a valid ${field === 'score' ? 'score' : 'maximum score'}.`,
        })
      }
      if (!Number.isFinite(Number(value))) {
        throw createError({
          statusCode: 400,
          statusMessage: `Every criterion requires a finite ${field === 'score' ? 'score' : 'maximum score'}.`,
        })
      }
    }
  }

  const grade = body?.grade == null ? null : String(body.grade).trim()
  const feedback = body?.feedback == null ? null : String(body.feedback)

  const service = await serverSupabaseServiceRole(event)
  const { data: result, error: resultError } = await service
    .from('canvas_ai_grading_results')
    .select('id, submission_attempt_id, job_id, rubric_version_id, criterion_feedback, raw_response')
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
  if (
    !assignment ||
    assignment.points_possible === null ||
    !Number.isFinite(maximum) ||
    maximum < 0
  ) {
    throw createError({
      statusCode: 409,
      statusMessage: 'The Canvas assignment maximum score is unavailable. Criteria cannot be saved until it is verified.',
    })
  }

  let rubricSnapshot = null
  if (result.rubric_version_id) {
    const { data, error } = await service.from('canvas_assignment_rubric_versions')
      .select('id, rubric')
      .eq('id', result.rubric_version_id)
      .eq('canvas_course_id', attempt.canvas_course_id)
      .eq('canvas_assignment_id', attempt.canvas_assignment_id)
      .maybeSingle()

    if (error) throw createError({ statusCode: 500, statusMessage: error.message })
    if (!data) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The exact Canvas rubric version used for this AI grading result is unavailable. Re-sync the rubric and generate a new AI grading result before reviewing.',
      })
    }
    rubricSnapshot = data.rubric
  }

  // The stored Canvas rubric snapshot is normally { rubric: [...] };
  // the validator expects the criteria array itself.
  const canonicalRubric = Array.isArray(rubricSnapshot)
    ? rubricSnapshot
    : Array.isArray(rubricSnapshot?.rubric)
      ? rubricSnapshot.rubric
      : null

  let validatedCriteria
  try {
    validatedCriteria = validateCanvasExaminerCriteria(
      body.criteria,
      canonicalRubric,
      {
        ...(result.raw_response || {}),
        criterion_feedback: result.criterion_feedback,
      },
      maximum,
    )
  } catch (criteriaError) {
    throw createError({ statusCode: 400, statusMessage: criteriaError.message })
  }

  const criteria = validatedCriteria.criteria
  const criteriaScore = validatedCriteria.totalScore

  if (Math.abs(score - criteriaScore) > 0.0001) {
    throw createError({
      statusCode: 400,
      statusMessage: `The overall score must equal the sum of criterion scores (${criteriaScore}).`,
    })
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
      p_examiner_criteria: criteria,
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
