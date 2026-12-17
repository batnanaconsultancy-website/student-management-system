export function normalizeCanvasProgressEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function selectExactCanvasIdentityCandidates(users, email) {
  const normalized = normalizeCanvasProgressEmail(email)
  if (!normalized) return []

  const matches = (Array.isArray(users) ? users : []).filter(user =>
    [user?.email, user?.login_id].some(
      value => normalizeCanvasProgressEmail(value) === normalized,
    ),
  )
  return matches
}

export function calculateCanvasMilestoneProgress(milestones, submissions) {
  const unique = new Map()

  for (const milestone of milestones || []) {
    const courseId = Number(milestone.canvas_course_id)
    const assignmentId = Number(milestone.canvas_assignment_id)
    if (
      Number.isSafeInteger(courseId) && courseId > 0 &&
      Number.isSafeInteger(assignmentId) && assignmentId > 0
    ) {
      unique.set(`${courseId}:${assignmentId}`, {
        courseId,
        assignmentId,
        assignmentName: typeof milestone.assignment_name === 'string'
          ? milestone.assignment_name
          : null,
      })
    }
  }

  const required = [...unique.values()]
  if (!required.length) {
    return {
      configured: false,
      required: 0,
      submitted: 0,
      percentage: null,
      milestones: [],
    }
  }

  const byKey = new Map(
    (submissions || []).map(row => [
      `${Number(row.canvas_course_id)}:${Number(row.canvas_assignment_id)}`,
      row,
    ]),
  )

  const results = required.map(item => {
    const row = byKey.get(`${item.courseId}:${item.assignmentId}`)
    const submitted = Boolean(row?.submitted_at)
    return {
      course_id: item.courseId,
      assignment_id: item.assignmentId,
      assignment_name: item.assignmentName,
      submitted,
      submitted_at: submitted ? row.submitted_at : null,
    }
  })

  const submitted = results.filter(item => item.submitted).length
  return {
    configured: true,
    required: required.length,
    submitted,
    percentage: Math.round((submitted / required.length) * 100),
    milestones: results,
  }
}
