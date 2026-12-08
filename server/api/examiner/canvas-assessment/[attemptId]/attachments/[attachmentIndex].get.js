import { createError, getQuery, getRouterParam, setResponseHeader } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAttempt } from '~/server/utils/canvasAssessmentAccess'
import { isCanvasEvidencePathForAttempt } from '~/server/utils/canvasEvidencePath'
import { extractCanvasAttachmentPreview } from '~/server/utils/canvasEvidenceExtractor'

const MAX_PREVIEW_BYTES = 20 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024

function safeFilename(value) {
  const filename = String(value || 'canvas-attachment')
    .replace(/[\/\\\r\n\0]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .slice(0, 180)

  return filename || 'canvas-attachment'
}

function extension(filename) {
  return String(filename || '').toLowerCase().split('.').pop()
}

function encodeRFC5987ValueChars(value) {
  return encodeURIComponent(String(value || 'canvas-attachment'))
    .replace(/[!'()*]/g, (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    )
}

function inlineMime(ext) {
  const types = {
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
  }
  return types[ext] || null
}

export default defineEventHandler(async (event) => {
  const attemptId = getRouterParam(event, 'attemptId')
  const rawIndex = getRouterParam(event, 'attachmentIndex')
  const index = Number(rawIndex)

  if (!attemptId || !/^\d+$/.test(String(rawIndex)) || !Number.isSafeInteger(index)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid attachment request.' })
  }

  const supabase = await serverSupabaseClient(event)
  const { attempt } = await requireCanvasAssessmentAttempt(event, supabase, attemptId)

  const attachments = Array.isArray(attempt.attachments) ? attempt.attachments : []
  const file = attachments[index]

  if (!file) {
    throw createError({ statusCode: 404, statusMessage: 'Attachment not found.' })
  }

  if (file.download_status !== 'archived' || !file.storage_path) {
    throw createError({ statusCode: 404, statusMessage: 'This attachment is not available in private evidence storage.' })
  }

  if (!isCanvasEvidencePathForAttempt(file.storage_path, attempt)) {
    throw createError({ statusCode: 403, statusMessage: 'Attachment storage path does not match this submission.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const { data: blob, error } = await service.storage
    .from('canvas-submission-evidence')
    .download(file.storage_path)

  if (error || !blob) {
    throw createError({ statusCode: 404, statusMessage: 'The archived attachment could not be retrieved.' })
  }

  const download = String(getQuery(event).download || '') === '1'

  if (Number(blob.size) > MAX_DOWNLOAD_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'This attachment exceeds the 50 MiB download limit.' })
  }

  const buffer = Buffer.from(await blob.arrayBuffer())

  if (!buffer.length) {
    throw createError({ statusCode: 422, statusMessage: 'The archived attachment is empty.' })
  }

  if (buffer.length > MAX_DOWNLOAD_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'This attachment exceeds the 50 MiB download limit.' })
  }

  if (!download && buffer.length > MAX_PREVIEW_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'This attachment exceeds the 20 MiB preview limit. Download the original file instead.' })
  }

  const filename = safeFilename(file.filename || file.display_name)
  const ext = extension(filename)

  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Cache-Control', 'private, no-store, max-age=0')
  const originalFilename = file.filename || file.display_name || filename
  const encodedFilename = encodeRFC5987ValueChars(originalFilename)
  setResponseHeader(event, 'Content-Disposition',
    `${download ? 'attachment' : 'inline'}; filename="${filename}"; filename*=UTF-8''${encodedFilename}`)

  if (download) {
    setResponseHeader(event, 'Content-Type', 'application/octet-stream')
    return buffer
  }

  const mediaType = inlineMime(ext)

  if (mediaType) {
    setResponseHeader(event, 'Content-Type', mediaType)
    return buffer
  }

  // Office documents and source/text formats are rendered as extracted
  // plain text. HTML is never returned as text/html or executed.
  try {
    const text = await extractCanvasAttachmentPreview(buffer, filename)
    setResponseHeader(event, 'Content-Type', 'text/plain; charset=utf-8')
    return text
  } catch (error) {
    throw createError({
      statusCode: 415,
      statusMessage: error?.message || 'Preview is not supported for this attachment. Download the original file instead.',
    })
  }
})
