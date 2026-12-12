import { createError, setResponseHeader } from 'h3'
import { requireStudentViewAdmin } from '~/server/utils/studentView'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  setResponseHeader(event, 'Pragma', 'no-cache')

  const { service } = await requireStudentViewAdmin(event)

  const { data: configuredCourses, error: coursesError } = await service
    .from('canvas_assessment_courses')
    .select('canvas_course_id')
    .eq('scope', 'canvas_bachelor')
    .eq('is_enabled', true)
    .order('canvas_course_id')

  if (coursesError) {
    console.error('Canvas feedback test course lookup failed:', coursesError)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to load enabled Bachelor assessment courses',
    })
  }

  const courseIds = [...new Set(
    (configuredCourses || [])
      .map((row) => Number(row.canvas_course_id))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  )]

  if (!courseIds.length) {
    return { data: [] }
  }

  const { data: selectedAssignments, error: assignmentsError } = await service
    .from('canvas_assessment_assignments')
    .select('canvas_course_id')
    .eq('scope', 'canvas_bachelor')
    .eq('is_assessment', true)
    .in('canvas_course_id', courseIds)

  if (assignmentsError) {
    console.error('Canvas feedback test assignment lookup failed:', assignmentsError)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to verify selected assessment assignments',
    })
  }

  const assignmentCounts = new Map()

  for (const assignment of selectedAssignments || []) {
    const id = Number(assignment.canvas_course_id)
    assignmentCounts.set(id, (assignmentCounts.get(id) || 0) + 1)
  }

  const eligibleCourseIds = courseIds.filter((id) => assignmentCounts.has(id))

  if (!eligibleCourseIds.length) {
    return { data: [] }
  }

  const { data: courseDetails, error: detailsError } = await service
    .from('canvas_courses')
    .select('canvas_course_id, name, course_code')
    .in('canvas_course_id', eligibleCourseIds)

  if (detailsError) {
    console.error('Canvas feedback test course names lookup failed:', detailsError)
    throw createError({
      statusCode: 500,
      statusMessage: 'Unable to load Canvas course names',
    })
  }

  const detailsById = new Map(
    (courseDetails || []).map((course) => [
      Number(course.canvas_course_id),
      course,
    ]),
  )

  return {
    data: eligibleCourseIds.map((id) => {
      const course = detailsById.get(id)

      return {
        canvasCourseId: id,
        name: course?.name || `Canvas course ${id}`,
        courseCode: course?.course_code || null,
        assignmentCount: assignmentCounts.get(id) || 0,
      }
    }),
  }
})
