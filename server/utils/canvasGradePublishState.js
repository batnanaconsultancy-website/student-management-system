/**
 * Canvas grade PUT requests can have an uncertain outcome when the
 * connection fails or Canvas returns a server-side error. Those outcomes
 * must be reconciled with Canvas before another PUT is attempted.
 */
export function isAmbiguousCanvasPublishError(error) {
  const status = Number(error?.statusCode || error?.status || 0)
  return !status || status === 408 || status >= 500
}

function normalizedGrade(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!text) return null
  const numeric = Number(text)
  return Number.isFinite(numeric) ? `number:${numeric}` : `text:${text.toLocaleLowerCase()}`
}

export function canvasGradeMatches(expectedGrade, actualGrade) {
  const expected = normalizedGrade(expectedGrade)
  const actual = normalizedGrade(actualGrade)
  return expected !== null && actual !== null && expected === actual
}
