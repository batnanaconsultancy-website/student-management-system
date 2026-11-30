import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'
import { extractCanvasSubmissionEvidence } from '../server/utils/canvasEvidenceExtractor.js'

test('extracts text from an archived plain-text attachment', async () => {
  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'report.txt',
      content_type: 'text/plain',
      download_status: 'archived',
      storage_path: 'attempt-1/report.txt',
    }],
    downloadFile: async (path) => {
      assert.equal(path, 'attempt-1/report.txt')
      return Buffer.from('The report identifies the problem and evaluates the solution.', 'utf8')
    },
  })

  assert.equal(result.extractedFileCount, 1)
  assert.equal(result.unreadableFileCount, 0)
  assert.equal(result.files[0].status, 'extracted')
  assert.match(result.text, /identifies the problem and evaluates the solution/)
})

test('does not claim an unarchived attachment was read', async () => {
  let downloadCalled = false

  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'report.pdf',
      download_status: 'pending',
      storage_path: null,
    }],
    downloadFile: async () => {
      downloadCalled = true
      throw new Error('Should not download.')
    },
  })

  assert.equal(downloadCalled, false)
  assert.equal(result.extractedFileCount, 0)
  assert.equal(result.files[0].status, 'unavailable')
  assert.equal(result.text, '')
})

test('marks unsupported attachment formats without treating them as evidence', async () => {
  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'submission.zip',
      download_status: 'archived',
      storage_path: 'attempt-1/submission.zip',
    }],
    downloadFile: async () => Buffer.from('not relevant'),
  })

  assert.equal(result.files[0].status, 'unsupported')
  assert.equal(result.extractedFileCount, 0)
  assert.equal(result.text, '')
})

test('marks corrupt PDF files as unreadable rather than claiming text extraction', async () => {
  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'corrupt.pdf',
      download_status: 'archived',
      storage_path: 'attempt-1/corrupt.pdf',
    }],
    downloadFile: async () => Buffer.from('this is not a valid PDF'),
  })

  assert.equal(result.files[0].status, 'unreadable')
  assert.equal(result.extractedFileCount, 0)
  assert.equal(result.text, '')
})

test('reports storage download failures as unreadable', async () => {
  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'report.txt',
      download_status: 'archived',
      storage_path: 'attempt-1/report.txt',
    }],
    downloadFile: async () => {
      throw new Error('Storage download failed.')
    },
  })

  assert.equal(result.files[0].status, 'unreadable')
  assert.match(result.files[0].message, /Storage download failed/)
  assert.equal(result.text, '')
})


test('extracts text from a real PDF fixture', async () => {
  const pdf = await readFile(new URL('./fixtures/sample.pdf', import.meta.url))

  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'sample.pdf',
      download_status: 'archived',
      storage_path: 'attempt-1/sample.pdf',
    }],
    downloadFile: async () => pdf,
  })

  assert.equal(result.files[0].status, 'extracted')
  assert.match(result.text, /PDF evidence: project evaluates solution/i)
})

test('extracts text from a real DOCX fixture', async () => {
  const docx = await readFile(new URL('./fixtures/sample.docx', import.meta.url))

  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'sample.docx',
      download_status: 'archived',
      storage_path: 'attempt-1/sample.docx',
    }],
    downloadFile: async () => docx,
  })

  assert.equal(result.files[0].status, 'extracted')
  assert.match(result.text, /DOCX evidence: implementation includes documented testing/i)
})


const MiB = 1024 * 1024

test('rejects an individual attachment larger than 20 MiB', async () => {
  let requestedMaxBytes = null

  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'oversized.txt',
      download_status: 'archived',
      storage_path: 'attempt-1/oversized.txt',
    }],
    maxFileBytes: 20,
    maxTotalBytes: 40,
    downloadFile: async (_storagePath, { maxBytes }) => {
      requestedMaxBytes = maxBytes
      return Buffer.alloc(maxBytes + 1, 0x61)
    },
  })

  assert.equal(requestedMaxBytes, 20)
  assert.equal(result.files[0].status, 'too_large')
  assert.match(result.files[0].message, /20 MiB/)
  assert.equal(result.extractedFileCount, 0)
  assert.equal(result.text, '')
})

test('enforces the 40 MiB aggregate attachment download limit', async () => {
  const requestedLimits = []
  let downloadCount = 0

  const result = await extractCanvasSubmissionEvidence({
    maxFileBytes: 20,
    maxTotalBytes: 40,
    attachments: [
      {
        filename: 'first.txt',
        download_status: 'archived',
        storage_path: 'attempt-1/first.txt',
      },
      {
        filename: 'second.txt',
        download_status: 'archived',
        storage_path: 'attempt-1/second.txt',
      },
      {
        filename: 'third.txt',
        download_status: 'archived',
        storage_path: 'attempt-1/third.txt',
      },
    ],
    downloadFile: async (_storagePath, { maxBytes }) => {
      requestedLimits.push(maxBytes)
      downloadCount += 1

      if (downloadCount <= 2) {
        return Buffer.alloc(19, 0x20)
      }

      return Buffer.alloc(maxBytes + 1, 0x20)
    },
  })

  assert.deepEqual(requestedLimits, [20, 20, 2])
  assert.equal(result.files[0].status, 'no_extractable_text')
  assert.equal(result.files[1].status, 'no_extractable_text')
  assert.equal(result.files[2].status, 'skipped_limit')
  assert.match(result.files[2].message, /remaining total extraction limit/)
  assert.equal(result.extractedFileCount, 0)
  assert.equal(result.files[2].text, '')
})

test('rejects a DOCX archive exceeding the expanded-size limit before Mammoth extraction', async () => {
  const zip = new JSZip()
  zip.file('word/document.xml', `<document>${'x'.repeat(2048)}</document>`)
  const docx = await zip.generateAsync({ type: 'nodebuffer' })

  const result = await extractCanvasSubmissionEvidence({
    attachments: [{
      filename: 'expanded.docx',
      download_status: 'archived',
      storage_path: 'attempt-1/expanded.docx',
    }],
    maxDocxExpandedBytes: 512,
    downloadFile: async () => docx,
  })

  assert.equal(result.files[0].status, 'unreadable')
  assert.match(result.files[0].message, /total expanded-size extraction limit/)
  assert.equal(result.extractedFileCount, 0)
  assert.equal(result.text, '')
})
