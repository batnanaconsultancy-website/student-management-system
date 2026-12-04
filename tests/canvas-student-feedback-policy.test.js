import test from 'node:test'
import assert from 'node:assert/strict'
import {
  hasActiveStudentEnrollment,
  normalizeIdentityEmail,
  parsePositiveCanvasId,
} from '../server/utils/canvasStudentFeedbackPolicy.js'

test('accepts positive safe integer Canvas IDs', () => {
  assert.equal(parsePositiveCanvasId('12345'), 12345)
  assert.equal(parsePositiveCanvasId(12345), 12345)
})

test('rejects invalid and unsafe Canvas IDs', () => {
  for (const value of [
    '', '  ', '1.5', '-2', '0', '1e3', 'abc',
    null, {}, Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal(parsePositiveCanvasId(value), null)
  }
})

test('normalizes identity emails', () => {
  assert.equal(
    normalizeIdentityEmail('  Student@Example.COM '),
    'student@example.com',
  )
  assert.equal(normalizeIdentityEmail(null), '')
})

test('requires an active StudentEnrollment in the exact course', () => {
  const enrollments = [
    { course_id: 10, type: 'StudentEnrollment', enrollment_state: 'active' },
    { course_id: 20, type: 'StudentEnrollment', enrollment_state: 'completed' },
    { course_id: 30, type: 'TeacherEnrollment', enrollment_state: 'active' },
  ]

  assert.equal(hasActiveStudentEnrollment(enrollments, 10), true)
  assert.equal(hasActiveStudentEnrollment(enrollments, 20), false)
  assert.equal(hasActiveStudentEnrollment(enrollments, 30), false)
  assert.equal(hasActiveStudentEnrollment(enrollments, 40), false)
  assert.equal(hasActiveStudentEnrollment(null, 10), false)
})
