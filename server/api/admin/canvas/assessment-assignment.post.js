import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import { requireCanvasAssessmentAdmin, assertCanvasAssessmentScope } from '~/server/utils/canvasAssessmentAuth'

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, supabase)
  const user = await serverSupabaseUser(event)
  const body = await readBody(event)
  const scope = body?.scope
  const courseId = Number(body?.canvasCourseId)
  const assignmentId = Number(body?.canvasAssignmentId)

  if (typeof body?.isAssessment !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'isAssessment must be a Boolean value.' })
  }

  const selected = body.isAssessment
  assertCanvasAssessmentScope(scope)
  if (![courseId, assignmentId].every(Number.isSafeInteger) || courseId <= 0 || assignmentId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'Valid course and assignment IDs are required.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data: course, error: courseError } = await service.from('canvas_assessment_courses')
    .select('is_enabled').eq('scope', scope).eq('canvas_course_id', courseId).maybeSingle()
  if (courseError) throw createError({ statusCode: 500, statusMessage: courseError.message })
  if (!course?.is_enabled) {
    throw createError({ statusCode: 409, statusMessage: 'Enable the course in this assessment scope first.' })
  }

  const { data: assignment, error: assignmentError } = await service.from('canvas_assignments')
    .select('canvas_assignment_id').eq('canvas_course_id', courseId)
    .eq('canvas_assignment_id', assignmentId).maybeSingle()
  if (assignmentError) throw createError({ statusCode: 500, statusMessage: assignmentError.message })
  if (!assignment) {
    throw createError({ statusCode: 404, statusMessage: 'Sync the course assignments before configuring assessment selection.' })
  }

  const { error: saveError } = await service.rpc('set_canvas_assessment_assignment', {
    p_scope: scope,
    p_canvas_course_id: courseId,
    p_canvas_assignment_id: assignmentId,
    p_is_assessment: selected,
    p_actor_email: user.email,
  })
  if (saveError) {
    const rpcStatusByCode = {
      '42501': 403,
      '22023': 400,
      'P0002': 404,
      '23514': 409,
    }
    const statusCode = rpcStatusByCode[saveError.code] || 500

    throw createError({
      statusCode,
      statusMessage: `Could not save assignment configuration and audit record: ${saveError.message}`,
    })
  }

  return { data: { scope, canvasCourseId: courseId, canvasAssignmentId: assignmentId, isAssessment: selected } }
})
