import { createError, getQuery } from 'h3'
import {
  serverSupabaseClient,
  serverSupabaseServiceRole,
  serverSupabaseUser,
} from '#supabase/server'
import { getCurrentPeriodStart, getPeriodBounds } from '~/server/utils/bachelorAssessmentPoints'

export default defineEventHandler(async (event) => {
  let user
  try {
    user = await serverSupabaseUser(event)
  } catch (error) {
    const message = String(error?.statusMessage || error?.message || '')
    if (message === 'Auth session missing!') {
      throw createError({ statusCode: 401, statusMessage: 'Not authenticated' })
    }
    throw error
  }

  if (!user?.email) {
    throw createError({ statusCode: 401, statusMessage: 'Not authenticated' })
  }

  const client = await serverSupabaseClient(event)
  const { data: adminRow, error: adminError } = await client
    .from('admin')
    .select('email')
    .eq('email', user.email)
    .maybeSingle()

  if (adminError) {
    console.error('Admin attendance period authorization check failed')
    throw createError({ statusCode: 500, statusMessage: 'Unable to verify admin access' })
  }

  if (!adminRow) {
    throw createError({ statusCode: 403, statusMessage: 'Admin access required' })
  }

  const query = getQuery(event)
  if (Array.isArray(query.periodStart)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid reporting period' })
  }

  const period = getPeriodBounds(query.periodStart || getCurrentPeriodStart())
  const serviceClient = serverSupabaseServiceRole(event)
  const { data: rows, error } = await serviceClient.rpc(
    'get_admin_attendance_period_summary',
    { p_period_start: period.startDate },
  )

  if (error) {
    console.error('Admin attendance period summary RPC failed:', error.message)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to load period attendance summary',
    })
  }

  return {
    period,
    data: (rows || []).map((row) => ({
      student_id: row.student_id,
      calendar_coverage_status: row.calendar_coverage_status,
      scheduled_attended: row.scheduled_attended,
      scheduled_total: row.scheduled_total,
    })),
  }
})
