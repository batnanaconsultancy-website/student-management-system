export function parsePositiveCanvasId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null

  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function normalizeIdentityEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function hasActiveStudentEnrollment(enrollments, courseId) {
  if (!Array.isArray(enrollments)) return false

  return enrollments.some((enrollment) =>
    Number(enrollment?.course_id) === Number(courseId) &&
    enrollment?.type === 'StudentEnrollment' &&
    enrollment?.enrollment_state === 'active'
  )
}
