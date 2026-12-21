import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const endpointPath = new URL(
  '../server/api/admin/canvas/assessment-examiner.post.js',
  import.meta.url,
)

test('Canvas Examiner scope endpoint authorizes admins before invoking the service RPC', async () => {
  const source = await readFile(endpointPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const rpcCall = source.indexOf("service.rpc('set_canvas_assessment_examiner_scope'")

  assert.notEqual(authorization, -1)
  assert.notEqual(rpcCall, -1)
  assert.ok(authorization < rpcCall)
})

test('Canvas Examiner scope endpoint accepts Faculty identity and validates the request', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /const facultyId = body\?\.facultyId/)
  assert.match(source, /UUID_PATTERN\.test\(facultyId\)/)
  assert.match(source, /typeof assigned !== 'boolean'/)
  assert.match(source, /assertCanvasAssessmentScope\(scope\)/)
  assert.match(source, /p_faculty_id: facultyId/)
  assert.match(source, /p_actor_email: user\.email/)
})

test('Canvas Examiner scope endpoint delegates mutations and does not write allocation tables directly', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /set_canvas_assessment_examiner_scope/)
  assert.doesNotMatch(source, /\.from\(['"]canvas_assessment_examiners['"]\)\s*\.(?:insert|upsert|update|delete)/)
  assert.doesNotMatch(source, /\.from\(['"]examiners['"]\)\s*\.(?:insert|upsert|update|delete)/)
  assert.doesNotMatch(source, /const examinerId = body\?\.examinerId/)
})

test('Canvas Examiner scope endpoint maps expected RPC failures to safe HTTP statuses', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /code === 'P0002'/)
  assert.match(source, /code === '42501'/)
  assert.match(source, /code === '23505'/)
  assert.match(source, /code === '22023'/)
})
