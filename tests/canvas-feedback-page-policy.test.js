import test from 'node:test'
import assert from 'node:assert/strict'
import {
  hasUsableCanvasFeedbackEvidence,
  isExpiredCanvasFeedbackAdminSession,
} from '../utils/canvasFeedbackAttempt.js'

test('text submission is eligible for reflective feedback', () => {
  assert.equal(hasUsableCanvasFeedbackEvidence({ body: 'A submission' }), true)
  assert.equal(hasUsableCanvasFeedbackEvidence({ body: '   ' }), false)
})

test('valid submitted HTTP and HTTPS links are eligible', () => {
  assert.equal(
    hasUsableCanvasFeedbackEvidence({ url: 'https://example.test/submission' }),
    true,
  )
  assert.equal(
    hasUsableCanvasFeedbackEvidence({ url: 'http://example.test/submission' }),
    true,
  )
  assert.equal(
    hasUsableCanvasFeedbackEvidence({ url: 'javascript:alert(1)' }),
    false,
  )
})

test('downloadable archived attachments are eligible without extracted text', () => {
  assert.equal(
    hasUsableCanvasFeedbackEvidence({
      body: '',
      attachments: [{
        contentType: 'application/pdf',
        downloadStatus: 'available',
        url: 'https://storage.example.test/signed/scanned.pdf',
      }],
    }),
    true,
  )
})

test('metadata-only and unavailable attachments are not eligible', () => {
  assert.equal(
    hasUsableCanvasFeedbackEvidence({
      attachments: [{
        downloadStatus: 'metadata_only',
        url: null,
      }],
    }),
    false,
  )
  assert.equal(
    hasUsableCanvasFeedbackEvidence({
      attachments: [{
        downloadStatus: 'temporarily_unavailable',
        url: null,
      }],
    }),
    false,
  )
  assert.equal(hasUsableCanvasFeedbackEvidence({ attachments: [] }), false)
  assert.equal(hasUsableCanvasFeedbackEvidence(null), false)
})

test('only the two explicit expired-session messages trigger expiry handling', () => {
  assert.equal(
    isExpiredCanvasFeedbackAdminSession({
      data: { statusMessage: 'No active Canvas feedback test session' },
    }),
    true,
  )
  assert.equal(
    isExpiredCanvasFeedbackAdminSession({
      data: { statusMessage: 'Canvas feedback test session is invalid or has expired' },
    }),
    true,
  )
  assert.equal(
    isExpiredCanvasFeedbackAdminSession({
      data: { statusMessage: 'This assignment is not enabled for student feedback' },
    }),
    false,
  )
})
