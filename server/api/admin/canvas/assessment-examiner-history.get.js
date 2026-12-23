import { createError } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAdmin } from '~/server/utils/canvasAssessmentAuth'

const PAGE_SIZE = 1000
const BATCH_SIZE = 200

async function readAll(service, table, columns, configure = query => query) {
  const rows = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await configure(service.from(table).select(columns))
      .range(offset, offset + PAGE_SIZE - 1)
    if (error) {
      console.error(`Canvas Examiner history query failed (${table}):`, error.message)
      throw createError({ statusCode: 500, statusMessage: 'Could not load Canvas Examiner history.' })
    }
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) break
  }
  return rows
}

async function readInBatches(service, table, columns, field, values, configure = query => query) {
  const rows = []
  for (let i = 0; i < values.length; i += BATCH_SIZE) {
    rows.push(...await readAll(service, table, columns, query =>
      configure(query.in(field, values.slice(i, i + BATCH_SIZE))),
    ))
  }
  return rows
}

const allocationKey = (scope, courseId, assignmentId) =>
  `${scope}:${courseId}:${assignmentId}`

export default defineEventHandler(async (event) => {
  const userClient = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, userClient)
  const service = await serverSupabaseServiceRole(event)

  const [
    examiners, faculty, scopes, courses, assignments,
    currentCourses, currentAssignments, audit, declarations,
    enabledCourses, enabledAssignments,
  ] = await Promise.all([
    readAll(service, 'examiners', 'id,name,email,is_active'),
    readAll(service, 'faculty', 'name,email,is_active,staff_type'),
    readAll(service, 'canvas_assessment_examiners', 'examiner_id,scope,assigned_by,assigned_at'),
    readAll(service, 'canvas_courses', 'canvas_course_id,name,course_code'),
    readAll(service, 'canvas_assignments', 'canvas_course_id,canvas_assignment_id,name'),
    readAll(service, 'canvas_assessment_examiner_courses', 'examiner_id,scope,canvas_course_id,assigned_by,assigned_at'),
    readAll(service, 'canvas_assessment_examiner_assignments', 'examiner_id,scope,canvas_course_id,canvas_assignment_id,assigned_by,assigned_at'),
    readAll(service, 'canvas_assessment_examiner_audit', 'id,actor_email,examiner_id,action,scope,canvas_course_id,canvas_assignment_id,old_value,new_value,created_at', q => q.order('created_at', { ascending: false })),
    readAll(service, 'canvas_examiner_completion_declarations', 'id,examiner_id,scope,submitted_by,declared_at,eligible_count,graded_count,remaining_count,published_count,explanation', q => q.order('declared_at', { ascending: false })),
    readAll(service, 'canvas_assessment_courses', 'scope,canvas_course_id,is_enabled'),
    readAll(service, 'canvas_assessment_assignments', 'scope,canvas_course_id,canvas_assignment_id,is_assessment'),
  ])

  const examinerById = new Map(examiners.map(row => [row.id, row]))
  const courseById = new Map(courses.map(row => [String(row.canvas_course_id), row]))
  const assignmentByKey = new Map(assignments.map(row => [
    `${row.canvas_course_id}:${row.canvas_assignment_id}`, row,
  ]))
  const facultyByEmail = new Map()
  for (const row of faculty) {
    const email = String(row.email || '').trim().toLowerCase()
    if (email && row.is_active && row.staff_type === 'teaching' && !facultyByEmail.has(email)) {
      facultyByEmail.set(email, row)
    }
  }

  const enabledCourseKeys = new Set(enabledCourses
    .filter(row => row.is_enabled === true)
    .map(row => `${row.scope}:${row.canvas_course_id}`))
  const eligibleKeys = new Set(enabledAssignments
    .filter(row => row.is_assessment === true &&
      enabledCourseKeys.has(`${row.scope}:${row.canvas_course_id}`))
    .map(row => allocationKey(row.scope, row.canvas_course_id, row.canvas_assignment_id)))

  const activeAllocations = currentAssignments.filter(row =>
    eligibleKeys.has(allocationKey(row.scope, row.canvas_course_id, row.canvas_assignment_id)))
  const courseIds = [...new Set(activeAllocations.map(row => row.canvas_course_id))]

  const attempts = await readInBatches(
    service,
    'canvas_submission_attempts',
    'id,canvas_course_id,canvas_assignment_id,is_latest',
    'canvas_course_id',
    courseIds,
    q => q.eq('is_latest', true),
  )

  const activeAssignmentKeys = new Set(activeAllocations.map(row =>
    `${row.canvas_course_id}:${row.canvas_assignment_id}`,
  ))
  const allocatedAttemptRows = attempts.filter(attempt =>
    activeAssignmentKeys.has(`${attempt.canvas_course_id}:${attempt.canvas_assignment_id}`),
  )
  const attemptIds = [...new Set(allocatedAttemptRows.map(row => row.id))]

  const reviews = await readInBatches(
    service,
    'canvas_examiner_reviews',
    'id,submission_attempt_id,examiner_id,status,created_at',
    'submission_attempt_id',
    attemptIds,
  )

  const latestReviews = new Map()
  for (const review of reviews) {
    const key = `${review.examiner_id}:${review.submission_attempt_id}`
    const previous = latestReviews.get(key)
    if (!previous ||
      String(review.created_at) > String(previous.created_at) ||
      (review.created_at === previous.created_at && review.id > previous.id)) {
      latestReviews.set(key, review)
    }
  }

  const reviewIds = [...new Set([...latestReviews.values()].map(row => row.id))]
  const publishJobs = await readInBatches(
    service,
    'canvas_grade_publish_jobs',
    'id,review_id,status,published_at,created_at,updated_at',
    'review_id',
    reviewIds,
  )
  const publishedReviewIds = new Set(
    publishJobs.filter(row => row.status === 'published').map(row => row.review_id),
  )

  const allocationsByExaminerScope = new Map(
    scopes.map(row => [`${row.examiner_id}:${row.scope}`, new Set()]),
  )
  for (const row of activeAllocations) {
    const key = `${row.examiner_id}:${row.scope}`
    if (!allocationsByExaminerScope.has(key)) allocationsByExaminerScope.set(key, new Set())
    allocationsByExaminerScope.get(key).add(
      allocationKey(row.scope, row.canvas_course_id, row.canvas_assignment_id),
    )
  }

  const currentProgress = []
  for (const [key, allocationKeys] of allocationsByExaminerScope) {
    const separator = key.indexOf(':')
    const examinerId = key.slice(0, separator)
    const scope = key.slice(separator + 1)
    const eligible = allocatedAttemptRows.filter(row =>
      allocationKeys.has(allocationKey(scope, row.canvas_course_id, row.canvas_assignment_id)))
    const approved = eligible
      .map(row => latestReviews.get(`${examinerId}:${row.id}`))
      .filter(row => row?.status === 'approved')

    currentProgress.push({
      examinerId,
      scope,
      eligibleCount: eligible.length,
      gradedCount: approved.length,
      remainingCount: Math.max(eligible.length - approved.length, 0),
      publishedCount: approved.filter(row => publishedReviewIds.has(row.id)).length,
      calculatedAt: new Date().toISOString(),
    })
  }

  return {
    data: {
      examiners: examiners.map(row => ({
        ...row,
        facultyName: facultyByEmail.get(String(row.email || '').trim().toLowerCase())?.name || null,
        hasActiveTeachingFaculty: facultyByEmail.has(String(row.email || '').trim().toLowerCase()),
      })),
      scopes,
      currentCourses: currentCourses.map(row => ({
        ...row,
        examinerName: examinerById.get(row.examiner_id)?.name || null,
        courseName: courseById.get(String(row.canvas_course_id))?.name || null,
      })),
      currentAssignments: currentAssignments.map(row => ({
        ...row,
        examinerName: examinerById.get(row.examiner_id)?.name || null,
        courseName: courseById.get(String(row.canvas_course_id))?.name || null,
        assignmentName: assignmentByKey.get(`${row.canvas_course_id}:${row.canvas_assignment_id}`)?.name || null,
      })),
      audit: audit.map(row => ({
        ...row,
        examinerName: examinerById.get(row.examiner_id)?.name || null,
        examinerEmail: examinerById.get(row.examiner_id)?.email || null,
        courseName: courseById.get(String(row.canvas_course_id))?.name || null,
        assignmentName: row.canvas_assignment_id == null
          ? null
          : assignmentByKey.get(`${row.canvas_course_id}:${row.canvas_assignment_id}`)?.name || null,
      })),
      declarations: declarations.map(row => ({
        ...row,
        examinerName: examinerById.get(row.examiner_id)?.name || null,
        examinerEmail: examinerById.get(row.examiner_id)?.email || null,
      })),
      currentProgress: currentProgress.map(row => ({
        ...row,
        examinerName: examinerById.get(row.examinerId)?.name || null,
        examinerEmail: examinerById.get(row.examinerId)?.email || null,
      })),
      progressNote: 'Live progress counts latest captured submissions in currently allocated, globally enabled assessment assignments. Completion declarations are point-in-time snapshots.',
    },
  }
})
