import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculateCanvasMilestoneProgress,
  normalizeCanvasProgressEmail,
  selectExactCanvasIdentityCandidates,
} from '../server/utils/finalProjectCanvasProgressPolicy.js'

test('deduplicates required milestones by course and assignment', () => {
  const result = calculateCanvasMilestoneProgress([
    {
      canvas_course_id: 10,
      canvas_assignment_id: 100,
      assignment_name: 'Final Project Submission',
    },
    {
      canvas_course_id: 10,
      canvas_assignment_id: 100,
      assignment_name: 'Duplicate should be deduplicated',
    },
    {
      canvas_course_id: 20,
      canvas_assignment_id: 200,
      assignment_name: 'Project Proposal',
    },
  ], [
    {
      canvas_course_id: 10,
      canvas_assignment_id: 100,
      submitted_at: '2026-12-10T10:00:00Z',
    },
  ])

  assert.equal(result.configured, true)
  assert.equal(result.required, 2)
  assert.equal(result.submitted, 1)
  assert.equal(result.percentage, 50)
  assert.equal(result.milestones.length, 2)
  assert.deepEqual(
    result.milestones.map(item => item.assignment_name),
    ['Duplicate should be deduplicated', 'Project Proposal'],
  )
})

test('counts submitted_at only, not grades or workflow state', () => {
  const result = calculateCanvasMilestoneProgress([
    { canvas_course_id: 10, canvas_assignment_id: 100 },
    { canvas_course_id: 10, canvas_assignment_id: 101 },
    { canvas_course_id: 10, canvas_assignment_id: 102 },
  ], [
    {
      canvas_course_id: 10,
      canvas_assignment_id: 100,
      grade: '100',
      workflow_state: 'graded',
    },
    {
      canvas_course_id: 10,
      canvas_assignment_id: 101,
      workflow_state: 'submitted',
      submitted_at: null,
    },
    {
      canvas_course_id: 10,
      canvas_assignment_id: 102,
      submitted_at: '2026-12-12T09:30:00Z',
    },
  ])

  assert.equal(result.required, 3)
  assert.equal(result.submitted, 1)
  assert.equal(result.percentage, 33)
  assert.deepEqual(
    result.milestones.map(item => item.submitted),
    [false, false, true],
  )
})

test('returns an unconfigured result when no valid milestones exist', () => {
  const result = calculateCanvasMilestoneProgress([
    { canvas_course_id: 0, canvas_assignment_id: 100 },
    { canvas_course_id: 10, canvas_assignment_id: -1 },
    { canvas_course_id: 'invalid', canvas_assignment_id: 200 },
  ], [])

  assert.deepEqual(result, {
    configured: false,
    required: 0,
    submitted: 0,
    percentage: null,
    milestones: [],
  })
})

test('normalizes Canvas progress identity emails', () => {
  assert.equal(
    normalizeCanvasProgressEmail('  Student@Example.COM '),
    'student@example.com',
  )
  assert.equal(normalizeCanvasProgressEmail(null), '')
})

test('selects only exact email or login identity candidates', () => {
  const exactEmail = { id: 1, email: 'student@example.com' }
  const exactLogin = { id: 2, login_id: 'STUDENT@example.com' }
  const partial = { id: 3, email: 'student+other@example.com' }
  const unrelated = { id: 4, email: 'other@example.com' }

  assert.deepEqual(
    selectExactCanvasIdentityCandidates(
      [exactEmail, exactLogin, partial, unrelated],
      ' Student@Example.com ',
    ),
    [exactEmail, exactLogin],
  )
})

test('returns no identity candidates for a missing email', () => {
  assert.deepEqual(
    selectExactCanvasIdentityCandidates(
      [{ id: 1, email: 'student@example.com' }],
      '',
    ),
    [],
  )
})
