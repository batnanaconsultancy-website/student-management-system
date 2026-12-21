import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import { requireCanvasAssessmentAdmin, assertCanvasAssessmentScope } from '~/server/utils/canvasAssessmentAuth'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function mapAllocationRpcError(error) {
  const code = error?.code

  if (code === 'P0002') {
    return createError({ statusCode: 404, statusMessage: error.message || 'Examiner, Canvas course or assignment was not found.' })
  }

  if (code === '42501') {
    return createError({ statusCode: 403, statusMessage: error.message || 'This assignment allocation is not permitted.' })
  }

  if (code === '23505') {
    return createError({ statusCode: 409, statusMessage: error.message || 'Duplicate identity records must be resolved before continuing.' })
  }

  if (code === '23514') {
    return createError({ statusCode: 409, statusMessage: error.message || 'The Examiner course allocation or global assessment configuration is not ready.' })
  }

  if (code === '22023') {
    return createError({ statusCode: 400, statusMessage: 'Invalid Examiner assignment allocation request.' })
  }

  console.error('Canvas Examiner assignment allocation RPC failed:', {
    code: error?.code,
    message: error?.message,
  })

  return createError({ statusCode: 500, statusMessage: 'Examiner assignment allocation update failed.' })
}

export default defineEventHandler(async (event) => {
  const userClient = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, userClient)

  const user = await serverSupabaseUser(event)
  const body = await readBody(event)

  const examinerId = body?.examinerId
  const scope = body?.scope
  const canvasCourseId = body?.canvasCourseId
  const canvasAssignmentId = body?.canvasAssignmentId
  const assigned = body?.assigned

  assertCanvasAssessmentScope(scope)

  if (typeof examinerId !== 'string' || !UUID_PATTERN.test(examinerId)) {
    throw createError({ statusCode: 400, statusMessage: 'A valid examinerId is required.' })
  }

  if (!Number.isSafeInteger(canvasCourseId) || canvasCourseId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'A valid canvasCourseId is required.' })
  }

  if (!Number.isSafeInteger(canvasAssignmentId) || canvasAssignmentId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'A valid canvasAssignmentId is required.' })
  }

  if (typeof assigned !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'assigned must be a boolean.' })
  }

  if (!user?.email) {
    throw createError({ statusCode: 401, statusMessage: 'Not authenticated.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data, error } = await service.rpc('set_canvas_assessment_examiner_assignment', {
    p_examiner_id: examinerId,
    p_scope: scope,
    p_canvas_course_id: canvasCourseId,
    p_canvas_assignment_id: canvasAssignmentId,
    p_assigned: assigned,
    p_actor_email: user.email,
  })

  if (error) throw mapAllocationRpcError(error)

  return { data }
})
