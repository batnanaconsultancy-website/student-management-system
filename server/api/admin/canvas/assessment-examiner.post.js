import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import { requireCanvasAssessmentAdmin, assertCanvasAssessmentScope } from '~/server/utils/canvasAssessmentAuth'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function mapScopeRpcError(error) {
  const code = error?.code

  if (code === 'P0002') {
    return createError({ statusCode: 404, statusMessage: 'Faculty record was not found.' })
  }

  if (code === '42501') {
    return createError({ statusCode: 403, statusMessage: error.message || 'This Examiner scope change is not permitted.' })
  }

  if (code === '23505') {
    return createError({ statusCode: 409, statusMessage: error.message || 'A duplicate identity must be resolved before continuing.' })
  }

  if (code === '22023') {
    return createError({ statusCode: 400, statusMessage: 'Invalid Examiner scope allocation request.' })
  }

  console.error('Canvas Examiner scope allocation RPC failed:', {
    code: error?.code,
    message: error?.message,
  })

  return createError({ statusCode: 500, statusMessage: 'Examiner scope update failed.' })
}

export default defineEventHandler(async (event) => {
  const userClient = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, userClient)

  const user = await serverSupabaseUser(event)
  const body = await readBody(event)
  const scope = body?.scope
  const facultyId = body?.facultyId
  const assigned = body?.assigned

  assertCanvasAssessmentScope(scope)

  if (typeof facultyId !== 'string' || !UUID_PATTERN.test(facultyId)) {
    throw createError({ statusCode: 400, statusMessage: 'A valid facultyId is required.' })
  }

  if (typeof assigned !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'assigned must be a boolean.' })
  }

  if (!user?.email) {
    throw createError({ statusCode: 401, statusMessage: 'Not authenticated.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data, error } = await service.rpc('set_canvas_assessment_examiner_scope', {
    p_faculty_id: facultyId,
    p_scope: scope,
    p_assigned: assigned,
    p_actor_email: user.email,
  })

  if (error) throw mapScopeRpcError(error)

  return { data }
})
