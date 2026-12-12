function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false

  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export function hasUsableCanvasFeedbackEvidence(attempt) {
  const body = typeof attempt?.body === 'string' ? attempt.body.trim() : ''

  if (body || isHttpUrl(attempt?.url)) return true

  return Array.isArray(attempt?.attachments) && attempt.attachments.some(
    (file) =>
      file?.downloadStatus === 'available' &&
      isHttpUrl(file?.url),
  )
}

export function isExpiredCanvasFeedbackAdminSession(error) {
  const message = String(
    error?.data?.statusMessage || error?.message || '',
  ).trim()

  return [
    'No active Canvas feedback test session',
    'Canvas feedback test session is invalid or has expired',
  ].includes(message)
}
