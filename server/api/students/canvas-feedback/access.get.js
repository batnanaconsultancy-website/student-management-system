import { createError } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { resolveStudentViewContext } from '~/server/utils/studentView'

// GET /api/students/canvas-feedback/access
// Checks only whether the selected student is eligible to see the menu.
// In Student View this returns eligibility metadata only; all private-data
// and write endpoints continue to reject Student View independently.
export default defineEventHandler(async (event) => {
  const client = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, client)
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
    studentView: context.isStudentView === true,
  }
})
