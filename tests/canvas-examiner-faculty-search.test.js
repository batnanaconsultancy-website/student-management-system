import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const endpointPath = new URL(
  '../server/api/admin/canvas/assessment-examiner-faculty.get.js',
  import.meta.url,
)

test('Canvas Examiner Faculty search requires admin authorization before directory access', async () => {
  const source = await readFile(endpointPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const facultyQuery = source.indexOf("service.from('faculty')")

  assert.notEqual(authorization, -1)
  assert.notEqual(facultyQuery, -1)
  assert.ok(authorization < facultyQuery)
})

test('Canvas Examiner Faculty search is bounded and accepts only active teaching Faculty', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /\.eq\('is_active', true\)/)
  assert.match(source, /\.eq\('staff_type', 'teaching'\)/)
  assert.match(source, /\.limit\(20\)/)
  assert.match(source, /term\.length < 2/)
  assert.match(source, /term\.length > 150/)
  assert.match(source, /replace\(\/\[%_\\\\\]\/g/)
})

test('Canvas Examiner Faculty search checks existing Examiner identities without creating or reactivating them', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /from\('examiners'\)/)
  assert.match(source, /\.select\('id, email, is_active'\)/)
  assert.match(source, /const email = \(examiner\.email \|\| ''\)\.trim\(\)\.toLowerCase\(\)/)
  assert.doesNotMatch(source, /\.in\('email', normalizedEmails\)/)
  assert.match(source, /examinerConflict: matches\.length > 1/)
  assert.match(source, /isActive: matches\[0\]\.is_active === true/)
  assert.doesNotMatch(source, /\.insert\(/)
  assert.doesNotMatch(source, /\.upsert\(/)
  assert.doesNotMatch(source, /\.update\(/)
})
