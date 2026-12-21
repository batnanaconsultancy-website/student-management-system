import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveCanvasAssessmentScope } from '../server/utils/canvasAssessmentAccessPolicy.js'

const bachelor = 'canvas_bachelor'
const masters = 'canvas_masters'

function access(overrides = {}) {
  return resolveCanvasAssessmentScope({
    scopes: [bachelor],
    enabledScopes: [bachelor],
    personalCourseAllocations: [{ scope: bachelor }],
    assignmentConfig: [{ scope: bachelor }],
    personalAssignmentAllocations: [{ scope: bachelor }],
    ...overrides,
  })
}

test('denies an Examiner with no assigned scopes', () => {
  assert.equal(access({ scopes: [] }).error.statusCode, 403)
})

test('denies a course not enabled in an assigned scope', () => {
  assert.equal(access({ enabledScopes: [] }).error.statusCode, 403)
})

test('does not accept an enabled scope the Examiner was not assigned', () => {
  assert.equal(access({
    scopes: [bachelor],
    enabledScopes: [masters],
    personalCourseAllocations: [{ scope: masters }],
    assignmentConfig: [{ scope: masters }],
    personalAssignmentAllocations: [{ scope: masters }],
  }).error.statusCode, 403)
})

test('denies an enabled course without an individual course allocation', () => {
  const result = access({ personalCourseAllocations: [] })
  assert.equal(result.error.statusCode, 403)
  assert.match(result.error.statusMessage, /course/i)
})

test('denies assignments not selected globally for assessment', () => {
  assert.equal(access({ assignmentConfig: [], personalAssignmentAllocations: [] }).error.statusCode, 403)
})

test('denies a globally selected assignment without an individual assignment allocation', () => {
  const result = access({ personalAssignmentAllocations: [] })
  assert.equal(result.error.statusCode, 403)
  assert.match(result.error.statusMessage, /assessment/i)
})

test('allows an Examiner with both exact individual allocations', () => {
  assert.deepEqual(access(), { scope: bachelor })
})

test('allows both scopes when the exact assignment is allocated in only one', () => {
  assert.deepEqual(access({
    scopes: [bachelor, masters],
    enabledScopes: [bachelor, masters],
    personalCourseAllocations: [{ scope: bachelor }, { scope: masters }],
    assignmentConfig: [{ scope: masters }],
    personalAssignmentAllocations: [{ scope: masters }],
  }), { scope: masters })
})

test('fails closed when global assignment configuration exists in both scopes even if the Examiner has one personal grant', () => {
  const result = access({
    scopes: [bachelor, masters],
    enabledScopes: [bachelor, masters],
    personalCourseAllocations: [{ scope: bachelor }, { scope: masters }],
    assignmentConfig: [{ scope: bachelor }, { scope: masters }],
    personalAssignmentAllocations: [{ scope: masters }],
  })
  assert.equal(result.error.statusCode, 409)
  assert.match(result.error.statusMessage, /multiple scopes/i)
})

test('detects duplicate global assignment configuration even when the Examiner has a course grant in only one scope', () => {
  const result = access({
    scopes: [bachelor, masters],
    enabledScopes: [bachelor, masters],
    personalCourseAllocations: [{ scope: masters }],
    assignmentConfig: [{ scope: bachelor }, { scope: masters }],
    personalAssignmentAllocations: [{ scope: masters }],
  })
  assert.equal(result.error.statusCode, 409)
  assert.match(result.error.statusMessage, /multiple scopes/i)
})

test('fails closed when an assignment is individually allocated in both scopes', () => {
  const result = access({
    scopes: [bachelor, masters],
    enabledScopes: [bachelor, masters],
    personalCourseAllocations: [{ scope: bachelor }, { scope: masters }],
    assignmentConfig: [{ scope: bachelor }, { scope: masters }],
    personalAssignmentAllocations: [{ scope: bachelor }, { scope: masters }],
  })
  assert.equal(result.error.statusCode, 409)
  assert.match(result.error.statusMessage, /multiple scopes/i)
})

test('ignores personal course allocations outside enabled Examiner scopes', () => {
  assert.equal(access({
    personalCourseAllocations: [{ scope: masters }],
  }).error.statusCode, 403)
})

test('ignores global assignment configuration outside personally assigned courses', () => {
  assert.equal(access({
    assignmentConfig: [{ scope: masters }],
    personalAssignmentAllocations: [{ scope: masters }],
  }).error.statusCode, 403)
})

test('ignores personal assignment allocations outside selected scopes', () => {
  assert.equal(access({
    personalAssignmentAllocations: [{ scope: masters }],
  }).error.statusCode, 403)
})

test('treats duplicate allocation rows for the same scope as one scope', () => {
  assert.deepEqual(access({
    personalCourseAllocations: [{ scope: bachelor }, { scope: bachelor }],
    assignmentConfig: [{ scope: bachelor }, { scope: bachelor }],
    personalAssignmentAllocations: [{ scope: bachelor }, { scope: bachelor }],
  }), { scope: bachelor })
})

test('a dormant personal course allocation does not grant access while the global course is disabled', () => {
  assert.equal(access({
    enabledScopes: [],
    personalCourseAllocations: [{ scope: bachelor }],
  }).error.statusCode, 403)
})

test('a dormant personal assignment allocation does not grant access when the global assignment is deselected', () => {
  assert.equal(access({
    assignmentConfig: [],
    personalAssignmentAllocations: [{ scope: bachelor }],
  }).error.statusCode, 403)
})
