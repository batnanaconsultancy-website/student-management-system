import { timingSafeEqual } from 'node:crypto'
import { createError, getHeader, readBody } from 'h3'
import { serverSupabaseServiceRole } from '#supabase/server'
import { syncFinalProjectCanvasStudent } from '~/server/utils/finalProjectCanvasProgress'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const expectedSecret = String(config.finalProjectCanvasSyncSecret || '')
  const suppliedSecret = String(
    getHeader(event, 'x-final-project-canvas-sync-secret') || '',
  )

  if (!expectedSecret) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Final Project Canvas sync secret is not configured.',
    })
  }

  const expected = Buffer.from(expectedSecret)
  const supplied = Buffer.from(suppliedSecret)
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Unauthorised Final Project Canvas sync request.',
    })
  }

  const body = await readBody(event)
  const offset = Number(body?.offset ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid Final Project Canvas sync offset.',
    })
  }

  const batchLimit = 20
  const service = await serverSupabaseServiceRole(event)
  const { data: assignments, error } = await service
    .from('final_project_assignments')
    .select('student_id')
    .eq('assessment_activated', true)
    .eq('archived', false)
    .order('student_id', { ascending: true })
    .range(offset, offset + batchLimit)

  if (error) {
    console.error('Unable to load active Final Project students for Canvas sync:', error)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to load active Final Project students.',
    })
  }

  const pageRows = assignments || []
  const hasMore = pageRows.length > batchLimit
  const studentIds = [...new Set(
    pageRows.slice(0, batchLimit).map(row => row.student_id).filter(Boolean),
  )]

  const results = []
  for (const studentId of studentIds) {
    try {
      const result = await syncFinalProjectCanvasStudent(service, studentId)
      results.push({
        student_id: studentId,
        status: result?.status || 'pending',
      })
    } catch (syncError) {
      console.error('Scheduled Final Project Canvas sync failed:', {
        studentId,
        message: syncError?.message,
      })
      results.push({ student_id: studentId, status: 'sync_error' })
    }
  }

  return {
    data: {
      processed: results.length,
      batch_limit: batchLimit,
      offset,
      next_offset: hasMore ? offset + batchLimit : null,
      results,
      has_more: hasMore,
    },
  }
})
