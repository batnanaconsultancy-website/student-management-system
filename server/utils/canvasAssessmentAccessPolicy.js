export function resolveCanvasAssessmentScope({
  scopes = [],
  enabledScopes = [],
  personalCourseAllocations = [],
  assignmentConfig = [],
  personalAssignmentAllocations = [],
} = {}) {
  const assigned = [...new Set(scopes)]
  if (!assigned.length) {
    return { error: { statusCode: 403, statusMessage: 'You have not been assigned to a Canvas assessment scope.' } }
  }

  const enabled = [...new Set(enabledScopes.filter(scope => assigned.includes(scope)))]
  if (!enabled.length) {
    return { error: { statusCode: 403, statusMessage: 'This Canvas assessment course is not enabled for your scope.' } }
  }

  const personallyAssignedCourses = [...new Set(
    personalCourseAllocations
      .filter(row => row && enabled.includes(row.scope))
      .map(row => row.scope),
  )]
  if (!personallyAssignedCourses.length) {
    return { error: { statusCode: 403, statusMessage: 'You have not been assigned to this Canvas assessment course.' } }
  }

  const globallySelectedAssignments = [...new Set(
    assignmentConfig
      .filter(row => row && enabled.includes(row.scope))
      .map(row => row.scope),
  )]

  if (globallySelectedAssignments.length > 1) {
    return { error: { statusCode: 409, statusMessage: 'This Canvas assessment is configured in multiple scopes. An administrator must resolve the configuration.' } }
  }

  const selectedAssignments = globallySelectedAssignments.filter(scope => personallyAssignedCourses.includes(scope))

  const personallyAssignedAssignments = [...new Set(
    personalAssignmentAllocations
      .filter(row => row && selectedAssignments.includes(row.scope))
      .map(row => row.scope),
  )]

  if (!personallyAssignedAssignments.length) {
    return { error: { statusCode: 403, statusMessage: 'You are not assigned to this Canvas assessment.' } }
  }

  return { scope: personallyAssignedAssignments[0] }
}
