import { createError } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAdmin } from '~/server/utils/canvasAssessmentAuth'

export default defineEventHandler(async (event) => {
  const userClient = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, userClient)

  const service = await serverSupabaseServiceRole(event)

  const [
    coursesResult,
    assignmentsResult,
    examinersResult,
    facultyResult,
    linksResult,
    examinerCoursesResult,
    examinerAssignmentsResult,
  ] = await Promise.all([
    service.from('canvas_assessment_courses')
      .select('scope, canvas_course_id, is_enabled, selected_by, selected_at'),
    service.from('canvas_assessment_assignments')
      .select('scope, canvas_course_id, canvas_assignment_id, is_assessment, selected_by, selected_at'),
    service.from('examiners')
      .select('id, name, email, is_active')
      .eq('is_active', true)
      .order('name'),
    service.from('faculty')
      .select('email')
      .eq('is_active', true)
      .eq('staff_type', 'teaching'),
    service.from('canvas_assessment_examiners')
      .select('examiner_id, scope, assigned_by, assigned_at'),
    service.from('canvas_assessment_examiner_courses')
      .select('examiner_id, scope, canvas_course_id, assigned_by, assigned_at'),
    service.from('canvas_assessment_examiner_assignments')
      .select('examiner_id, scope, canvas_course_id, canvas_assignment_id, assigned_by, assigned_at'),
  ])

  for (const result of [
    coursesResult,
    assignmentsResult,
    examinersResult,
    facultyResult,
    linksResult,
    examinerCoursesResult,
    examinerAssignmentsResult,
  ]) {
    if (result.error) {
      console.error('Canvas assessment admin configuration query failed:', result.error.message)
      throw createError({ statusCode: 500, statusMessage: 'Could not load Canvas assessment configuration.' })
    }
  }

  const teachingEmails = new Set(
    (facultyResult.data || []).map(faculty =>
      String(faculty.email || '').trim().toLowerCase(),
    ),
  )

  return {
    data: {
      courses: coursesResult.data || [],
      assignments: assignmentsResult.data || [],
      examiners: (examinersResult.data || []).filter(examiner =>
        teachingEmails.has(String(examiner.email || '').trim().toLowerCase()),
      ),
      examinerScopes: linksResult.data || [],
      examinerCourses: examinerCoursesResult.data || [],
      examinerAssignments: examinerAssignmentsResult.data || [],
    },
  }
})
