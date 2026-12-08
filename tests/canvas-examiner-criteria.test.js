import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCanvasExaminerCriteria,
  validateCanvasExaminerCriteria,
} from '../server/utils/canvasExaminerCriteria.js'

const rubric = [
  {
    id: 'criterion-a',
    description: 'Research',
    long_description: 'Quality of research and sources',
    points: 10,
    ratings: [
      { id: 'a-low', description: 'Developing', points: 4 },
      { id: 'a-high', description: 'Excellent', points: 10 },
    ],
  },
  {
    id: 'criterion-b',
    description: 'Analysis',
    long_description: 'Depth of analysis',
    points: 5,
    ratings: [
      { id: 'b-low', description: 'Developing', points: 2 },
      { id: 'b-high', description: 'Excellent', points: 5 },
    ],
  },
]

test('builds editable criteria from the original Canvas rubric and AI feedback', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {
    criterion_feedback: [
      {
        criterion_id: 'criterion-a',
        score: 8,
        evidence: 'Several relevant sources',
        feedback: 'Good source selection',
      },
    ],
  })

  assert.equal(criteria.length, 2)
  assert.equal(criteria[0].criterion_name, 'Research')
  assert.equal(criteria[0].max_score, 10)
  assert.equal(criteria[0].score, 8)
  assert.equal(criteria[0].ratings.length, 2)
  assert.equal(criteria[1].score, 0)
})

test('builds editable criteria from AI-generated criteria when no Canvas rubric exists', () => {
  const criteria = buildCanvasExaminerCriteria([], {
    generated_criteria: [
      {
        criterion_id: 'generated-1',
        criterion_name: 'Structure',
        description: 'Logical structure',
        max_score: 6,
      },
      {
        criterion_id: 'generated-2',
        criterion_name: 'Content',
        description: 'Relevant content',
        max_score: 4,
      },
    ],
    criterion_feedback: [
      { criterion_id: 'generated-2', score: 3, feedback: 'Mostly relevant' },
    ],
  })

  assert.equal(criteria.length, 2)
  assert.equal(criteria[0].criterion_name, 'Structure')
  assert.equal(criteria[1].score, 3)
})

test('restores Examiner edits by stable criterion ID', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {}, [
    {
      criterion_id: 'criterion-a',
      criterion_name: 'Revised research',
      description: 'Updated description',
      max_score: 9,
      score: 7,
      evidence: 'Examiner evidence',
      feedback: 'Examiner feedback',
    },
  ])

  assert.equal(criteria[0].criterion_name, 'Revised research')
  assert.equal(criteria[0].max_score, 9)
  assert.equal(criteria[0].score, 7)
  assert.equal(criteria[1].criterion_name, 'Analysis')
})

test('accepts edited criteria when total allocation is preserved', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {})
  criteria[0].max_score = 9
  criteria[1].max_score = 6
  criteria[0].score = 8
  criteria[1].score = 5

  const result = validateCanvasExaminerCriteria(criteria, rubric, {}, 20)

  assert.equal(result.totalScore, 13)
  assert.equal(result.criteria.reduce((sum, item) => sum + item.max_score, 0), 15)
})

test('rejects added or removed criteria', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {})
  assert.throws(
    () => validateCanvasExaminerCriteria(criteria.slice(1), rubric, {}, 20),
    /match the original/,
  )
})

test('rejects changed total maximum allocation', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {})
  criteria[0].max_score = 11

  assert.throws(
    () => validateCanvasExaminerCriteria(criteria, rubric, {}, 20),
    /total criteria maximum/,
  )
})

test('rejects a criterion score above its maximum', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {})
  criteria[0].score = 11

  assert.throws(
    () => validateCanvasExaminerCriteria(criteria, rubric, {}, 20),
    /between 0 and its maximum/,
  )
})

test('rejects a total criterion score above the Canvas assignment maximum', () => {
  const criteria = buildCanvasExaminerCriteria(rubric, {})
  criteria[0].score = 10
  criteria[1].score = 5

  assert.throws(
    () => validateCanvasExaminerCriteria(criteria, rubric, {}, 14),
    /exceeds the Canvas assignment maximum/,
  )
})
