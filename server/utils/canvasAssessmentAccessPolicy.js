export function resolveCanvasAssessmentScope({
  scopes = [],
  enabledScopes = [],
  assignmentConfig = [],
} = {}) {
  const assigned = [...new Set(scopes)]
  if (!assigned.length) {
    return { error: { statusCode: 403, statusMessage: 'You have not been assigned to a Canvas assessment scope.' } }
  }

  const enabled = [...new Set(enabledScopes.filter(scope => assigned.includes(scope)))]
  if (!enabled.length) {
    return { error: { statusCode: 403, statusMessage: 'This Canvas assessment course is not enabled for your scope.' } }
  }

  const matches = [...new Set(
    assignmentConfig
      .filter(row => row && enabled.includes(row.scope))
      .map(row => row.scope),
  )]

  if (!matches.length) {
    return { error: { statusCode: 403, statusMessage: 'You are not assigned to this Canvas assessment.' } }
  }

  if (matches.length > 1) {
    return { error: { statusCode: 409, statusMessage: 'This Canvas assessment is configured in multiple scopes. An administrator must resolve the configuration.' } }
  }

  return { scope: matches[0] }
}
