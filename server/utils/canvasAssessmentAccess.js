import { createError } from 'h3'
import { serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentExaminer } from '~/server/utils/canvasAssessmentAuth'
import { resolveCanvasAssessmentScope } from '~/server/utils/canvasAssessmentAccessPolicy'

export async function requireCanvasAssessmentAttempt(event, supabase, attemptId) {
  const identity = await requireCanvasAssessmentExaminer(event, supabase)
  if (!identity.scopes.length) {
    throw createError({ statusCode: 403, statusMessage: 'You have not been assigned to a Canvas assessment scope.' })
  }

  const { data: attempt, error: attemptError } = await supabase
    .from('canvas_submission_attempts')
    .select('id, canvas_course_id, canvas_assignment_id, canvas_student_id, attempt, is_latest, submission_type, submitted_at, body, url, attachments, rubric_assessment, content_sha256, captured_at, canvas_students(name, email)')
    .eq('id', attemptId)
    .maybeSingle()
  if (attemptError) throw createError({ statusCode: 500, statusMessage: attemptError.message })
  if (!attempt) throw createError({ statusCode: 404, statusMessage: 'Canvas submission attempt not found.' })

  const service = await serverSupabaseServiceRole(event)

  const { data: enabledCourses, error: courseError } = await service
    .from('canvas_assessment_courses')
    .select('scope')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('is_enabled', true)
    .in('scope', identity.scopes)
  if (courseError) throw createError({ statusCode: 500, statusMessage: courseError.message })

  const enabledScopes = [...new Set((enabledCourses || []).map(row => row.scope))]
  if (!enabledScopes.length) {
    throw createError({ statusCode: 403, statusMessage: 'This Canvas assessment course is not enabled for your scope.' })
  }

  const { data: personalCourseAllocations, error: personalCourseError } = await supabase
    .from('canvas_assessment_examiner_courses')
    .select('scope')
    .eq('examiner_id', identity.examiner.id)
    .eq('canvas_course_id', attempt.canvas_course_id)
    .in('scope', enabledScopes)
  if (personalCourseError) {
    throw createError({ statusCode: 500, statusMessage: personalCourseError.message })
  }

  const courseScopes = [...new Set((personalCourseAllocations || []).map(row => row.scope))]
  if (!courseScopes.length) {
    throw createError({ statusCode: 403, statusMessage: 'You have not been assigned to this Canvas assessment course.' })
  }

  const { data: assignmentConfig, error: configError } = await service
    .from('canvas_assessment_assignments')
    .select('scope')
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .eq('is_assessment', true)
    .in('scope', enabledScopes)
  if (configError) throw createError({ statusCode: 500, statusMessage: configError.message })

  const selectedScopes = [...new Set((assignmentConfig || []).map(row => row.scope))]
  const { data: personalAssignmentAllocations, error: personalAssignmentError } = await supabase
    .from('canvas_assessment_examiner_assignments')
    .select('scope')
    .eq('examiner_id', identity.examiner.id)
    .eq('canvas_course_id', attempt.canvas_course_id)
    .eq('canvas_assignment_id', attempt.canvas_assignment_id)
    .in('scope', selectedScopes.length ? selectedScopes : courseScopes)
  if (personalAssignmentError) {
    throw createError({ statusCode: 500, statusMessage: personalAssignmentError.message })
  }

  const decision = resolveCanvasAssessmentScope({
    scopes: identity.scopes,
    enabledScopes,
    personalCourseAllocations,
    assignmentConfig,
    personalAssignmentAllocations,
  })
  if (decision.error) throw createError(decision.error)

  return { ...identity, attempt, scope: decision.scope }
}
