import mammoth from 'mammoth'
import JSZip from 'jszip'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 40 * 1024 * 1024
const MAX_TOTAL_TEXT = 100000
const MAX_FILE_TEXT = 60000
const MAX_PDF_PAGES = 200
const MAX_DOCX_ENTRIES = 2048
const MAX_DOCX_ENTRY_BYTES = 25 * 1024 * 1024
const MAX_DOCX_EXPANDED_BYTES = 100 * 1024 * 1024
const MAX_VISUAL_FILES = 20
const MAX_VISUAL_BYTES = 30 * 1024 * 1024

function result(file, status, text = '', message = null) {
  return {
    filename: file.filename || file.display_name || 'Unnamed attachment',
    content_type: file.content_type || null,
    status,
    message,
    text: String(text).slice(0, MAX_FILE_TEXT),
  }
}

function extension(filename) {
  return String(filename || '').toLowerCase().split('.').pop()
}

function cleanText(value) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function extractPdf(buffer) {
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
  })
  const pages = []
  let collectedLength = 0

  try {
    const document = await loadingTask.promise

    if (document.numPages > MAX_PDF_PAGES) {
      throw new Error(`PDF exceeds the ${MAX_PDF_PAGES}-page extraction limit.`)
    }

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber)

      try {
        const content = await page.getTextContent()
        const parts = []

        for (const item of content.items) {
          if (typeof item.str !== 'string' || !item.str) continue

          const remaining = MAX_FILE_TEXT - collectedLength
          if (remaining <= 0) break

          const part = item.str.slice(0, remaining)
          parts.push(part)
          collectedLength += part.length + 1
        }

        pages.push(parts.join(' '))
      } finally {
        page.cleanup()
      }

      if (collectedLength >= MAX_FILE_TEXT) break
    }
  } finally {
    // Cleanup must also run when PDF parsing fails.
    await loadingTask.destroy().catch(() => {})
  }

  return cleanText(pages.join('\n\n')).slice(0, MAX_FILE_TEXT)
}

async function validateDocxArchive(
  buffer,
  {
    maxEntries = MAX_DOCX_ENTRIES,
    maxEntryBytes = MAX_DOCX_ENTRY_BYTES,
    maxExpandedBytes = MAX_DOCX_EXPANDED_BYTES,
  } = {},
) {
  // JSZip reads the ZIP directory here; it does not inflate document entries.
  const archive = await JSZip.loadAsync(buffer, {
    checkCRC32: false,
    createFolders: false,
  })

  const entries = Object.values(archive.files).filter((entry) => !entry.dir)

  if (entries.length > maxEntries) {
    throw new Error(`DOCX archive exceeds the ${maxEntries}-entry extraction limit.`)
  }

  let expandedBytes = 0

  for (const entry of entries) {
    const size = Number(entry._data?.uncompressedSize)

    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error('DOCX archive contains an invalid expanded-size entry.')
    }

    if (size > maxEntryBytes) {
      throw new Error('DOCX archive contains an entry exceeding the expanded-size limit.')
    }

    expandedBytes += size

    if (expandedBytes > maxExpandedBytes) {
      throw new Error('DOCX archive exceeds the total expanded-size extraction limit.')
    }
  }
}
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'jsonl', 'xml',
  'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less', 'js', 'mjs', 'cjs',
  'jsx', 'ts', 'tsx', 'vue', 'py', 'pyw', 'java', 'kt', 'kts', 'c', 'h',
  'cc', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'sh', 'bash',
  'zsh', 'sql', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties',
  'env', 'r', 'ipynb', 'makefile', 'dockerfile', 'gradle', 'graphql', 'gql',
])

function decodeEntities(value) {
  const named = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: '–',
    mdash: '—', hellip: '…', bull: '•', copy: '©', reg: '®', trade: '™',
  }

  return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (entity, code) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? entity
    const hex = code[1]?.toLowerCase() === 'x'
    const number = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10)
    if (!Number.isFinite(number) || number <= 0 || number > 0x10ffff) return ' '
    try { return String.fromCodePoint(number) } catch { return ' ' }
  })
}

function xmlOrHtmlToText(value) {
  return cleanText(decodeEntities(String(value || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|section|article|blockquote|li)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ')))
}

async function extractOdt(buffer, limits = {}) {
  await validateDocxArchive(buffer, limits)
  const archive = await JSZip.loadAsync(buffer, {
    checkCRC32: false,
    createFolders: false,
  })
  const content = archive.file('content.xml')
  if (!content) throw new Error('ODT archive does not contain content.xml.')
  const xml = await content.async('string')
  return xmlOrHtmlToText(xml).slice(0, MAX_FILE_TEXT)
}

function extractRtf(buffer) {
  let value = buffer.toString('latin1')

  value = value.replace(/\\'[0-9a-f]{2}/gi, (match) => {
    const byte = Number.parseInt(match.slice(2), 16)
    return new TextDecoder('windows-1252').decode(Uint8Array.of(byte))
  })

  value = value.replace(/\\u(-?\d+)\??/g, (_match, number) => {
    let code = Number(number)
    if (code < 0) code += 65536
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '
  })

  value = value
    .replace(/\\\*\\[a-z]+\b[^{}]*(?:\{[^{}]*\}[^{}]*)?/gi, ' ')
    .replace(/\\(par|line|row)\b ?/gi, '\n')
    .replace(/\\tab\b ?/gi, '\t')
    .replace(/\\[a-z]+-?\d* ?/gi, ' ')
    .replace(/\\([{}\\])/g, '$1')
    .replace(/[{}]/g, ' ')

  return cleanText(value).slice(0, MAX_FILE_TEXT)
}

async function extractDocument(buffer, filename, docxLimits = {}) {
  const ext = extension(filename)

  if (ext === 'pdf') return extractPdf(buffer)

  if (ext === 'docx') {
    await validateDocxArchive(buffer, docxLimits)
    const extracted = await mammoth.extractRawText({ buffer })
    return cleanText(extracted.value).slice(0, MAX_FILE_TEXT)
  }

  if (ext === 'odt') return extractOdt(buffer, docxLimits)
  if (ext === 'rtf') return extractRtf(buffer)

  if (TEXT_EXTENSIONS.has(ext)) {
    const decoded = buffer.toString('utf8').replace(/^\uFEFF/, '')
    if (['html', 'htm', 'xhtml', 'xml'].includes(ext)) {
      return xmlOrHtmlToText(decoded).slice(0, MAX_FILE_TEXT)
    }
    return cleanText(decoded).slice(0, MAX_FILE_TEXT)
  }

  return null
}


function detectRasterImage(buffer) {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) return 'image/png'

  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  ) return 'image/jpeg'

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) return 'image/webp'

  if (
    buffer.length >= 6 &&
    ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))
  ) return 'image/gif'

  return null
}

function isPdf(buffer) {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-'
}

async function collectVisualEvidence(buffer, filename, limits = {}) {
  const ext = extension(filename)
  const items = []

  if (ext === 'pdf' && isPdf(buffer)) {
    items.push({
      filename: filename || 'submission.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      data: buffer.toString('base64'),
      byteLength: buffer.length,
    })
    return items
  }

  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) {
    const mimeType = detectRasterImage(buffer)
    if (mimeType) {
      items.push({
        filename: filename || 'submission-image',
        kind: 'image',
        mimeType,
        data: buffer.toString('base64'),
        byteLength: buffer.length,
      })
    }
    return items
  }

  if (!['docx', 'odt'].includes(ext)) return items

  await validateDocxArchive(buffer, limits)

  const archive = await JSZip.loadAsync(buffer, {
    checkCRC32: false,
    createFolders: false,
  })

  const imageEntries = Object.values(archive.files).filter((entry) => {
    if (entry.dir) return false
    const name = entry.name.replace(/\\/g, '/')
    if (ext === 'docx') return /^word\/media\//i.test(name)
    return /^Pictures\//i.test(name)
  })

  for (const entry of imageEntries) {
    const imageBuffer = await entry.async('nodebuffer')
    const mimeType = detectRasterImage(imageBuffer)

    // Do not trust archive names or declared MIME types. Only send recognised
    // PNG/JPEG/WebP/GIF byte signatures to the vision model.
    if (!mimeType) continue

    items.push({
      filename: `${filename || 'document'}:${entry.name}`,
      kind: 'image',
      mimeType,
      data: imageBuffer.toString('base64'),
      byteLength: imageBuffer.length,
    })
  }

  return items
}

export async function extractCanvasSubmissionEvidence({
  attachments = [],
  downloadFile,
  maxFileBytes = MAX_FILE_BYTES,
  maxTotalBytes = MAX_TOTAL_BYTES,
  maxDocxEntries = MAX_DOCX_ENTRIES,
  maxDocxEntryBytes = MAX_DOCX_ENTRY_BYTES,
  maxDocxExpandedBytes = MAX_DOCX_EXPANDED_BYTES,
}) {
  const files = []
  const visualEvidence = []
  let totalBytes = 0
  let totalText = 0
  let totalVisualBytes = 0

  const visualCount = () => visualEvidence.length

  for (const file of attachments) {
    if (file.download_status !== 'archived' || !file.storage_path) {
      files.push(result(
        file,
        'unavailable',
        '',
        'The attachment was not archived in private evidence storage.',
      ))
      continue
    }

    const filename = file.filename || file.display_name || 'Unnamed attachment'
    const ext = extension(filename)
    const supportedText = ['pdf', 'docx', 'odt', 'rtf'].includes(ext) || TEXT_EXTENSIONS.has(ext)
    const supportedVisual = ['pdf', 'docx', 'odt', 'png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)

    if (!supportedText && !supportedVisual) {
      files.push(result(
        file,
        'unsupported',
        '',
        'This file format is not supported for extraction. Legacy DOC files require a document converter.',
      ))
      continue
    }

    const remainingBytes = maxTotalBytes - totalBytes
    if (remainingBytes <= 0) {
      files.push(result(file, 'skipped_limit', '', 'The total extraction limit for this submission was reached.'))
      continue
    }

    const maxBytes = Math.min(maxFileBytes, remainingBytes)

    try {
      const downloaded = await downloadFile(file.storage_path, { maxBytes })
      const buffer = Buffer.from(downloaded)

      if (buffer.length > maxBytes) {
        const status = maxBytes < maxFileBytes ? 'skipped_limit' : 'too_large'
        const message = status === 'too_large'
          ? 'The file exceeds the 20 MiB extraction limit.'
          : 'The remaining total extraction limit was exceeded.'
        files.push(result(file, status, '', message))
        continue
      }

      if (!buffer.length) {
        files.push(result(file, 'unreadable', '', 'The archived file is empty.'))
        continue
      }

      totalBytes += buffer.length

      let extracted = null
      let textError = null

      if (supportedText) {
        try {
          extracted = await extractDocument(buffer, filename, {
            maxEntries: maxDocxEntries,
            maxEntryBytes: maxDocxEntryBytes,
            maxExpandedBytes: maxDocxExpandedBytes,
          })
        } catch (error) {
          textError = error
        }
      }

      let visualItems = []
      let visualError = null

      if (supportedVisual) {
        try {
          visualItems = await collectVisualEvidence(buffer, filename, {
            maxEntries: maxDocxEntries,
            maxEntryBytes: maxDocxEntryBytes,
            maxExpandedBytes: maxDocxExpandedBytes,
          })
        } catch (error) {
          visualError = error
        }
      }

      let addedVisualCount = 0
      let addedVisualBytes = 0

      for (const item of visualItems) {
        if (visualCount() >= MAX_VISUAL_FILES) break

        const remainingVisualBytes = MAX_VISUAL_BYTES - totalVisualBytes - addedVisualBytes
        if (item.byteLength > remainingVisualBytes) continue

        visualEvidence.push(item)
        addedVisualCount += 1
        addedVisualBytes += item.byteLength
      }

      totalVisualBytes += addedVisualBytes

      const hasText = typeof extracted === 'string' && Boolean(extracted.trim())
      const hasVisual = addedVisualCount > 0

      if (hasText) {
        const remaining = MAX_TOTAL_TEXT - totalText

        if (remaining <= 0) {
          files.push(result(
            file,
            hasVisual ? 'visual_only' : 'skipped_limit',
            '',
            hasVisual
              ? 'Visual evidence was retained; the total extracted-text limit was reached.'
              : 'The total extracted-text limit was reached.',
          ))
          continue
        }

        const text = extracted.slice(0, remaining)
        totalText += text.length
        files.push(result(
          file,
          'extracted',
          text,
          hasVisual ? `Visual evidence also included (${addedVisualCount} item(s)).` : null,
        ))
        continue
      }

      if (hasVisual) {
        files.push(result(
          file,
          'visual_only',
          '',
          'No selectable text was extracted. Visual evidence was retained for AI inspection.',
        ))
        continue
      }

      if (textError || visualError) {
        const error = textError || visualError
        files.push(result(
          file,
          'unreadable',
          '',
          `Evidence extraction failed: ${String(error?.message || 'unknown error').slice(0, 300)}`,
        ))
        continue
      }

      if (extracted === null && !supportedVisual) {
        files.push(result(file, 'unsupported', '', 'Unsupported file format.'))
        continue
      }

      if (visualItems.length && !hasVisual) {
        files.push(result(
          file,
          'skipped_limit',
          '',
          'Visual evidence was detected but exceeded the visual evidence count or size limit.',
        ))
        continue
      }

      files.push(result(
        file,
        'no_extractable_text',
        '',
        'No readable text or supported visual content was found. The file may be empty, encrypted or use an unsupported image format.',
      ))
    } catch (error) {
      if (error?.code === 'CANVAS_EVIDENCE_TOO_LARGE') {
        const status = maxBytes < maxFileBytes ? 'skipped_limit' : 'too_large'
        const message = status === 'too_large'
          ? 'The file exceeds the 20 MiB extraction limit.'
          : 'The remaining total extraction limit was exceeded.'
        files.push(result(file, status, '', message))
        continue
      }

      files.push(result(
        file,
        'unreadable',
        '',
        `Evidence extraction failed: ${String(error?.message || 'unknown error').slice(0, 300)}`,
      ))
    }
  }

  const usableStatuses = ['extracted', 'visual_only']

  return {
    files,
    text: files
      .filter((file) => file.status === 'extracted' && file.text)
      .map((file) => `FILE: ${file.filename}\n${file.text}`)
      .join('\n\n')
      .slice(0, MAX_TOTAL_TEXT),
    visualEvidence,
    extractedFileCount: files.filter((file) => usableStatuses.includes(file.status)).length,
    unreadableFileCount: files.filter((file) => !usableStatuses.includes(file.status)).length,
    visualEvidenceCount: visualEvidence.length,
    visualEvidenceBytes: totalVisualBytes,
  }
}

// Read-only, bounded extraction for the authenticated attachment-preview endpoint.
export async function extractCanvasAttachmentPreview(buffer, filename) {
  const input = Buffer.from(buffer || [])

  if (!input.length) {
    throw new Error('The attachment is empty.')
  }

  if (input.length > MAX_FILE_BYTES) {
    throw new Error('The attachment exceeds the 20 MiB preview limit.')
  }

  const ext = extension(filename)

  if (!['docx', 'odt', 'rtf'].includes(ext) && !TEXT_EXTENSIONS.has(ext)) {
    throw new Error('This attachment format is not supported for text preview.')
  }

  const extracted = await extractDocument(input, filename)

  if (extracted === null) {
    throw new Error('This attachment format is not supported for text preview.')
  }

  return String(extracted || '').slice(0, MAX_FILE_TEXT)
}
