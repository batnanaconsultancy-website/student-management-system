import { createError, getCookie } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import {
  resolveStudentViewContext,
  STUDENT_VIEW_COOKIE,
} from '~/server/utils/studentView'

// GET /api/students/canvas-feedback/access
// Used only to decide whether to display the student navigation link.
// Actual feature APIs independently enforce all access rules.
export default defineEventHandler(async (event) => {
  if (getCookie(event, STUDENT_VIEW_COOKIE)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Canvas Assessment Feedback is unavailable in Student View',
    })
  }

  const client = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, client)

  if (context.isStudentView) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Canvas Assessment Feedback is unavailable in Student View',
    })
  }

  const service = serverSupabaseServiceRole(event)

  const { data: assignment, error } = await service
    .from('final_project_assignments')
    .select('id')
    .eq('student_id', context.student.id)
    .eq('assessment_activated', true)
    .eq('archived', false)
    .maybeSingle()

  if (error) {
    console.error('Canvas feedback menu eligibility lookup failed:', error)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to verify Canvas Assessment Feedback eligibility',
    })
  }

  return {
    eligible: Boolean(assignment),
  }
})
