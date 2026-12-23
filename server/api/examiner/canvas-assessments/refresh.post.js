import { createError } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentExaminer } from '~/server/utils/canvasAssessmentAuth'
import { resolveCanvasAssessmentScope } from '~/server/utils/canvasAssessmentAccessPolicy'
import { listAssignmentSubmissions } from '~/server/utils/canvasApi'
import { captureCanvasAssignmentAttempts } from '~/server/utils/canvasSync'

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  const identity = await requireCanvasAssessmentExaminer(event, supabase)

  if (!identity.scopes.length) {
    return { data: { assignmentsRefreshed: 0, submissionsFetched: 0, attemptsCaptured: 0 } }
  }

  const service = await serverSupabaseServiceRole(event)

  const [coursesResult, assignmentsResult, personalCoursesResult, personalAssignmentsResult] = await Promise.all([
    service.from('canvas_assessment_courses')
      .select('scope, canvas_course_id, is_enabled')
      .in('scope', identity.scopes)
      .eq('is_enabled', true),
    service.from('canvas_assessment_assignments')
      .select('scope, canvas_course_id, canvas_assignment_id')
      .in('scope', identity.scopes)
      .eq('is_assessment', true),
    supabase.from('canvas_assessment_examiner_courses')
      .select('scope, canvas_course_id')
      .eq('examiner_id', identity.examiner.id)
      .in('scope', identity.scopes),
    supabase.from('canvas_assessment_examiner_assignments')
      .select('scope, canvas_course_id, canvas_assignment_id')
      .eq('examiner_id', identity.examiner.id)
      .in('scope', identity.scopes),
  ])

  for (const result of [coursesResult, assignmentsResult, personalCoursesResult, personalAssignmentsResult]) {
    if (result.error) {
      throw createError({ statusCode: 500, statusMessage: result.error.message })
    }
  }

  const enabledCourses = coursesResult.data || []
  const configuredAssignments = assignmentsResult.data || []
  const personalCourses = personalCoursesResult.data || []
  const personalAssignments = personalAssignmentsResult.data || []

  // Validate the complete refresh set before making any Canvas requests.
  const authorisedAssignments = []
  for (const assignment of configuredAssignments) {
    const enabledScopes = enabledCourses
      .filter(row => row.canvas_course_id === assignment.canvas_course_id)
      .map(row => row.scope)

    const personalCourseAllocations = personalCourses.filter(row =>
      row.canvas_course_id === assignment.canvas_course_id,
    )
    const assignmentConfig = configuredAssignments.filter(row =>
      row.canvas_course_id === assignment.canvas_course_id &&
      row.canvas_assignment_id === assignment.canvas_assignment_id,
    )
    const personalAssignmentAllocations = personalAssignments.filter(row =>
      row.canvas_course_id === assignment.canvas_course_id &&
      row.canvas_assignment_id === assignment.canvas_assignment_id,
    )

    const decision = resolveCanvasAssessmentScope({
      scopes: identity.scopes,
      enabledScopes,
      personalCourseAllocations,
      assignmentConfig,
      personalAssignmentAllocations,
    })

    if (decision.error) {
      if (decision.error.statusCode === 403) continue
      throw createError(decision.error)
    }

    authorisedAssignments.push({
      canvasCourseId: assignment.canvas_course_id,
      canvasAssignmentId: assignment.canvas_assignment_id,
      scope: decision.scope,
    })
  }

  const uniqueAssignments = [
    ...new Map(authorisedAssignments.map(row => [
      `${row.canvasCourseId}:${row.canvasAssignmentId}`,
      row,
    ])).values(),
  ]

  let submissionsFetched = 0
  let attemptsCaptured = 0

  for (const assignment of uniqueAssignments) {
    try {
      const submissions = await listAssignmentSubmissions(
        assignment.canvasCourseId,
        assignment.canvasAssignmentId,
      )
      const usableSubmissions = submissions.filter(row => row.user_id || row.user?.id)
      const captureResult = await captureCanvasAssignmentAttempts(
        service,
        assignment.canvasCourseId,
        assignment.canvasAssignmentId,
        usableSubmissions,
        new Map(),
      )

      submissionsFetched += submissions.length
      attemptsCaptured += captureResult.attemptsCaptured
    } catch (error) {
      throw createError({
        statusCode: error.statusCode || 500,
        statusMessage: `Refresh failed for Canvas course ${assignment.canvasCourseId}, assessment ${assignment.canvasAssignmentId}: ${error.message || 'Unknown error'}. Earlier authorised assessments, if any, may already have been refreshed.`,
      })
    }
  }

  return {
    data: {
      assignmentsRefreshed: uniqueAssignments.length,
      submissionsFetched,
      attemptsCaptured,
    },
  }
})
