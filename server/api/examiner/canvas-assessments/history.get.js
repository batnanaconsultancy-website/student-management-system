import { createError, getQuery } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireExaminer } from '~/server/utils/finalProjectAuth'

const PAGE_SIZE = 50

function check(result) {
  if (result?.error) {
    throw createError({
      statusCode: 500,
      statusMessage: result.error.message || 'Unable to load Examiner history.',
    })
  }
}

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  const { examiner } = await requireExaminer(event, supabase)
  const query = getQuery(event)
  const pageValue = String(query.page ?? '1')
  const requestedPage = /^\d+$/.test(pageValue) ? Number(pageValue) : NaN
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0
    ? Math.min(requestedPage, 10000)
    : 1
  const service = await serverSupabaseServiceRole(event)

  // Historical access is based on Examiner identity, not current allocations.
  const reviewResult = await service.from('canvas_examiner_reviews')
    .select('id, grading_result_id, submission_attempt_id, status, review_score, review_grade, approved_score, approved_grade, examiner_feedback, examiner_criteria, criterion_reviews, approved_at, created_at, updated_at')
    .eq('examiner_id', examiner.id)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range((page - 1) * PAGE_SIZE, (page * PAGE_SIZE))
  check(reviewResult)

  const fetched = reviewResult.data || []
  const hasMore = fetched.length > PAGE_SIZE
  const reviews = fetched.slice(0, PAGE_SIZE)

  if (!reviews.length) {
    return { data: { reviews: [], page, pageSize: PAGE_SIZE, hasMore: false } }
  }

  const reviewIds = reviews.map(row => row.id)
  const resultIds = [...new Set(reviews.map(row => row.grading_result_id).filter(Boolean))]
  const attemptIds = [...new Set(reviews.map(row => row.submission_attempt_id).filter(Boolean))]

  const [publishResult, aiResult, attemptResult] = await Promise.all([
    service.from('canvas_grade_publish_jobs')
      .select('id, review_id, status, requested_by, attempts, last_error, audit_logged_at, audit_error, created_at, updated_at, published_at')
      .in('review_id', reviewIds)
      .order('created_at', { ascending: false }),
    service.from('canvas_ai_grading_results')
      .select('id, job_id, submission_attempt_id, provider, model, rubric_version_id, suggested_score, suggested_grade, criterion_feedback, overall_feedback, rationale, created_at')
      .in('id', resultIds),
    service.from('canvas_submission_attempts')
      .select('id, canvas_course_id, canvas_assignment_id, canvas_student_id, attempt, is_latest, submission_type, submitted_at, captured_at')
      .in('id', attemptIds),
  ])
  check(publishResult)
  check(aiResult)
  check(attemptResult)

  const publicationJobs = publishResult.data || []
  const aiResults = aiResult.data || []
  const attempts = attemptResult.data || []
  const jobIds = [...new Set(aiResults.map(row => row.job_id).filter(Boolean))]
  const courseIds = [...new Set(attempts.map(row => row.canvas_course_id))]
  const assignmentIds = [...new Set(attempts.map(row => row.canvas_assignment_id))]
  const studentIds = [...new Set(attempts.map(row => row.canvas_student_id).filter(Boolean))]

  const [gradingJobResult, courseResult, assignmentResult, studentResult] = await Promise.all([
    jobIds.length
      ? service.from('canvas_ai_grading_jobs').select('id, scope, status, created_at, updated_at').in('id', jobIds)
      : Promise.resolve({ data: [], error: null }),
    courseIds.length
      ? service.from('canvas_courses').select('canvas_course_id, name, course_code').in('canvas_course_id', courseIds)
      : Promise.resolve({ data: [], error: null }),
    courseIds.length
      ? service.from('canvas_assignments').select('canvas_course_id, canvas_assignment_id, name, points_possible, due_at').in('canvas_course_id', courseIds).in('canvas_assignment_id', assignmentIds)
      : Promise.resolve({ data: [], error: null }),
    studentIds.length
      ? service.from('canvas_students').select('id, name, email').in('id', studentIds)
      : Promise.resolve({ data: [], error: null }),
  ])
  check(gradingJobResult)
  check(courseResult)
  check(assignmentResult)
  check(studentResult)

  const mapById = rows => new Map((rows || []).map(row => [row.id, row]))
  const gradingJobs = mapById(gradingJobResult.data)
  const aiResultsById = mapById(aiResults)
  const attemptsById = mapById(attempts)
  const students = mapById(studentResult.data)
  const courses = new Map((courseResult.data || []).map(row => [String(row.canvas_course_id), row]))
  const assignments = new Map((assignmentResult.data || []).map(row => [
    `${row.canvas_course_id}:${row.canvas_assignment_id}`,
    row,
  ]))
  const publicationsByReview = new Map()

  for (const job of publicationJobs) {
    const rows = publicationsByReview.get(job.review_id) || []
    rows.push(job)
    publicationsByReview.set(job.review_id, rows)
  }

  const history = reviews.map(review => {
    const ai = aiResultsById.get(review.grading_result_id) || null
    const gradingJob = ai ? gradingJobs.get(ai.job_id) || null : null
    const attempt = attemptsById.get(review.submission_attempt_id) || null

    return {
      ...review,
      scope: gradingJob?.scope || null,
      gradingJob,
      aiResult: ai,
      attempt,
      student: attempt ? students.get(attempt.canvas_student_id) || null : null,
      course: attempt ? courses.get(String(attempt.canvas_course_id)) || null : null,
      assignment: attempt
        ? assignments.get(`${attempt.canvas_course_id}:${attempt.canvas_assignment_id}`) || null
        : null,
      publicationJobs: publicationsByReview.get(review.id) || [],
    }
  })

  return {
    data: { reviews: history, page, pageSize: PAGE_SIZE, hasMore },
  }
})
