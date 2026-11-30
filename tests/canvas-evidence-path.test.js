import test from 'node:test'
import assert from 'node:assert/strict'
import { isCanvasEvidencePathForAttempt } from '../server/utils/canvasEvidencePath.js'

const attempt = {
  canvas_course_id: 439,
  canvas_assignment_id: 6448,
  canvas_student_id: 'a1234567-1234-1234-1234-123456789abc',
  attempt: 1,
}

test('accepts an attachment belonging to the exact attempt', () => {
  assert.equal(
    isCanvasEvidencePathForAttempt(
      '439/6448/a1234567-1234-1234-1234-123456789abc/1/123-report.pdf',
      attempt,
    ),
    true,
  )
})

test('rejects another student path', () => {
  assert.equal(
    isCanvasEvidencePathForAttempt(
      '439/6448/another-student/1/123-report.pdf',
      attempt,
    ),
    false,
  )
})

test('rejects another attempt number', () => {
  assert.equal(
    isCanvasEvidencePathForAttempt(
      '439/6448/a1234567-1234-1234-1234-123456789abc/2/123-report.pdf',
      attempt,
    ),
    false,
  )
})

test('rejects another course or assignment', () => {
  assert.equal(
    isCanvasEvidencePathForAttempt(
      '440/6448/a1234567-1234-1234-1234-123456789abc/1/123-report.pdf',
      attempt,
    ),
    false,
  )
})

test('rejects paths with unexpected extra segments', () => {
  assert.equal(
    isCanvasEvidencePathForAttempt(
      '439/6448/a1234567-1234-1234-1234-123456789abc/1/subfolder/report.pdf',
      attempt,
    ),
    false,
  )
})

test('rejects traversal and malformed paths', () => {
  for (const path of [
    '',
    null,
    '../439/6448/student/1/report.pdf',
    '439/6448/student/1/../other/report.pdf',
    '439/6448/student/1\\other.pdf',
    '439/6448/student',
  ]) {
    assert.equal(isCanvasEvidencePathForAttempt(path, attempt), false)
  }
})
