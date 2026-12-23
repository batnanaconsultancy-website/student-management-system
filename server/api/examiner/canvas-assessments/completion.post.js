import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentExaminer } from '~/server/utils/canvasAssessmentAuth'

const VALID_SCOPES = new Set(['canvas_bachelor', 'canvas_masters'])
const MAX_EXPLANATION_LENGTH = 4000

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  const identity = await requireCanvasAssessmentExaminer(event, supabase)
  const body = await readBody(event)

  const scope = String(body?.scope || '').trim()
  const explanation = body?.explanation == null
    ? null
    : String(body.explanation).trim()

  if (!VALID_SCOPES.has(scope)) {
    throw createError({ statusCode: 400, statusMessage: 'A valid assessment scope is required.' })
  }

  if (!identity.scopes.includes(scope)) {
    throw createError({ statusCode: 403, statusMessage: 'You are not assigned to this assessment scope.' })
  }

  if (explanation && explanation.length > MAX_EXPLANATION_LENGTH) {
    throw createError({ statusCode: 400, statusMessage: 'The explanation must not exceed 4000 characters.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data, error } = await service.rpc('create_canvas_examiner_completion_declaration', {
    p_examiner_id: identity.examiner.id,
    p_scope: scope,
    p_submitted_by: identity.examiner.email,
    p_explanation: explanation || null,
  })

  if (error) {
    const message = error.message || 'Unable to save the completion declaration.'
    const statusCode = error.code === '42501'
      ? 403
      : error.code === '22023'
        ? 400
        : 500

    throw createError({ statusCode, statusMessage: message })
  }

  return { data }
})
