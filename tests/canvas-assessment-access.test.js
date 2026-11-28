import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveCanvasAssessmentScope } from '../server/utils/canvasAssessmentAccessPolicy.js'

const bachelor = 'canvas_bachelor'
const masters = 'canvas_masters'

test('denies an Examiner with no assigned scopes', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [], enabledScopes: [bachelor], assignmentConfig: [{ scope: bachelor }] })
  assert.equal(result.error.statusCode, 403)
})

test('denies a course not enabled in an assigned scope', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor], enabledScopes: [], assignmentConfig: [{ scope: bachelor }] })
  assert.equal(result.error.statusCode, 403)
})

test('does not accept an enabled scope the Examiner was not assigned', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor], enabledScopes: [masters], assignmentConfig: [{ scope: masters }] })
  assert.equal(result.error.statusCode, 403)
})

test('denies assignments not selected for assessment', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor], enabledScopes: [bachelor], assignmentConfig: [] })
  assert.equal(result.error.statusCode, 403)
})

test('allows an assigned Examiner to access a selected assessment assignment', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor], enabledScopes: [bachelor], assignmentConfig: [{ scope: bachelor }] })
  assert.deepEqual(result, { scope: bachelor })
})

test('allows an Examiner with both scopes when the assignment belongs to only one', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor, masters], enabledScopes: [bachelor, masters], assignmentConfig: [{ scope: masters }] })
  assert.deepEqual(result, { scope: masters })
})

test('fails closed when an assignment is configured in both scopes', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor, masters], enabledScopes: [bachelor, masters], assignmentConfig: [{ scope: bachelor }, { scope: masters }] })
  assert.equal(result.error.statusCode, 409)
  assert.match(result.error.statusMessage, /multiple scopes/i)
})

test('treats duplicate rows for the same scope as one scope', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor], enabledScopes: [bachelor], assignmentConfig: [{ scope: bachelor }, { scope: bachelor }] })
  assert.deepEqual(result, { scope: bachelor })
})

test('ignores assignment rows outside the Examiner enabled scopes', () => {
  const result = resolveCanvasAssessmentScope({ scopes: [bachelor], enabledScopes: [bachelor], assignmentConfig: [{ scope: masters }] })
  assert.equal(result.error.statusCode, 403)
})
