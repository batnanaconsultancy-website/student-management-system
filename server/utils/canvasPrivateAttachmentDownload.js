import { isCanvasEvidencePathForAttempt } from './canvasEvidencePath.js'

function downloadError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

export async function downloadPrivateCanvasAttachment({
  service,
  storagePath,
  attempt,
  maxBytes = 20 * 1024 * 1024,
  fetchImpl = fetch,
}) {
  if (!isCanvasEvidencePathForAttempt(storagePath, attempt)) {
    throw downloadError(
      403,
      'The attachment does not belong to this submission attempt',
    )
  }

  const { data, error } = await service.storage
    .from('canvas-submission-evidence')
    .createSignedUrl(storagePath, 60)

  if (error || !data?.signedUrl) {
    throw downloadError(502, 'Unable to retrieve the archived attachment')
  }

  let response

  try {
    response = await fetchImpl(data.signedUrl, {
      signal: AbortSignal.timeout(30000),
    })
  } catch {
    throw downloadError(502, 'Unable to retrieve the archived attachment')
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw downloadError(502, 'Unable to retrieve the archived attachment')
  }

  if (!response.body) {
    throw downloadError(502, 'Storage returned an empty attachment stream')
  }

  const contentLengthHeader = response.headers.get('content-length')
  const contentLength = Number(contentLengthHeader)

  if (
    contentLengthHeader !== null &&
    Number.isFinite(contentLength) &&
    contentLength > maxBytes
  ) {
    await response.body.cancel().catch(() => {})
    throw downloadError(413, 'The attachment exceeds the permitted preview limit')
  }

  const reader = response.body.getReader()
  const chunks = []
  let downloadedBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      downloadedBytes += value.byteLength

      if (downloadedBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw downloadError(413, 'The attachment exceeds the permitted preview limit')
      }

      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks, downloadedBytes)
}
