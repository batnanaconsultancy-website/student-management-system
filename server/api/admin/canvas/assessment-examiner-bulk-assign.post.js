import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import { requireCanvasAssessmentAdmin, assertCanvasAssessmentScope } from '~/server/utils/canvasAssessmentAuth'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event) => {
  const userClient = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, userClient)

  const user = await serverSupabaseUser(event)
  const body = await readBody(event)

  if (typeof body?.examinerId !== 'string' || !UUID_PATTERN.test(body.examinerId)) {
    throw createError({ statusCode: 400, statusMessage: 'A valid examinerId is required.' })
  }

  assertCanvasAssessmentScope(body?.scope)

  if (!Number.isSafeInteger(body?.canvasCourseId) || body.canvasCourseId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'A valid canvasCourseId is required.' })
  }

  if (!user?.email) {
    throw createError({ statusCode: 401, statusMessage: 'Not authenticated.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data, error } = await service.rpc('bulk_set_canvas_assessment_examiner_assignments', {
    p_examiner_id: body.examinerId,
    p_scope: body.scope,
    p_canvas_course_id: body.canvasCourseId,
    p_actor_email: user.email,
  })

  if (error) {
    const statusCode = error.code === 'P0002' ? 404
      : error.code === '42501' ? 403
        : error.code === '23505' || error.code === '23514' ? 409
          : error.code === '22023' ? 400 : 500

    if (statusCode === 500) {
      console.error('Canvas Examiner bulk allocation RPC failed:', {
        code: error.code,
        message: error.message,
      })
    }

    throw createError({
      statusCode,
      statusMessage: statusCode === 500
        ? 'Bulk Examiner assignment allocation failed.'
        : error.message || 'Bulk Examiner assignment allocation could not be completed.',
    })
  }

  return { data }
})
