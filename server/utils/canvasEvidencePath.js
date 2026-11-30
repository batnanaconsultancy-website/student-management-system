export function isCanvasEvidencePathForAttempt(storagePath, attempt) {
  if (typeof storagePath !== 'string' || !storagePath || !attempt) return false

  const parts = storagePath.split('/')
  // Archive paths have exactly five segments:
  // course / assignment / student / attempt / file.
  if (parts.length !== 5 || parts.some((part) =>
    !part || part === '.' || part === '..' || part.includes('\\')
  )) return false

  const [courseId, assignmentId, studentId, attemptNumber] = parts
  return courseId === String(attempt.canvas_course_id)
    && assignmentId === String(attempt.canvas_assignment_id)
    && studentId === String(attempt.canvas_student_id)
    && attemptNumber === String(attempt.attempt)
}
