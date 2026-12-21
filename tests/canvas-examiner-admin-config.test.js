import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const endpointPath = new URL(
  '../server/api/admin/canvas/assessment-config.get.js',
  import.meta.url,
)

test('admin configuration endpoint authorizes before creating the service-role client', async () => {
  const source = await readFile(endpointPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const serviceClient = source.indexOf('await serverSupabaseServiceRole(event)')

  assert.notEqual(authorization, -1)
  assert.notEqual(serviceClient, -1)
  assert.ok(authorization < serviceClient)
})

test('admin configuration endpoint loads global and individual allocation records', async () => {
  const source = await readFile(endpointPath, 'utf8')

  for (const table of [
    'canvas_assessment_courses',
    'canvas_assessment_assignments',
    'canvas_assessment_examiners',
    'canvas_assessment_examiner_courses',
    'canvas_assessment_examiner_assignments',
  ]) {
    assert.ok(source.includes(`from('${table}')`), `Expected query for ${table}`)
  }

  assert.match(source, /examinerCourses:\s*examinerCoursesResult\.data/)
  assert.match(source, /examinerAssignments:\s*examinerAssignmentsResult\.data/)
  assert.match(source, /examinerScopes:\s*linksResult\.data/)
})

test('admin configuration endpoint preserves active teaching Faculty filtering for Examiner identities', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /from\('faculty'\)/)
  assert.match(source, /\.eq\('is_active', true\)/)
  assert.match(source, /\.eq\('staff_type', 'teaching'\)/)
  assert.match(source, /teachingEmails\.has/)
})

test('admin configuration endpoint does not expose allocation data before admin authorization', async () => {
  const source = await readFile(endpointPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const firstQuery = source.indexOf('Promise.all([')

  assert.ok(authorization >= 0)
  assert.ok(firstQuery > authorization)
})
