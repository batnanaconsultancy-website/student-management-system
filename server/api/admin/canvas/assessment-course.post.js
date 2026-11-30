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

  if (typeof body?.enabled !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'enabled must be a Boolean value.' })
  }

  const enabled = body.enabled
  assertCanvasAssessmentScope(scope)
  const existingMastersCourseIds = new Set([201, 328, 385, 421, 427, 432, 434, 443, 447, 548])
  if (scope === 'canvas_bachelor' && existingMastersCourseIds.has(courseId)) {
    throw createError({ statusCode: 409, statusMessage: 'This existing Canvas Masters course is reserved for the Masters assessment scope.' })
  }
  if (!Number.isSafeInteger(courseId) || courseId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'A valid canvasCourseId is required.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data: course, error: courseError } = await service
    .from('canvas_courses').select('canvas_course_id').eq('canvas_course_id', courseId).maybeSingle()
  if (courseError) throw createError({ statusCode: 500, statusMessage: courseError.message })
  if (!course) {
    throw createError({ statusCode: 404, statusMessage: 'Discover/sync this Canvas course before selecting it.' })
  }

  const { error: saveError } = await service.rpc('set_canvas_assessment_course', {
    p_scope: scope,
    p_canvas_course_id: courseId,
    p_is_enabled: enabled,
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
      statusMessage: `Could not save course configuration and audit record: ${saveError.message}`,
    })
  }

  return { data: { scope, canvasCourseId: courseId, enabled } }
})
