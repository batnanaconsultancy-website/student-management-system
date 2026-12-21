import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const endpointPath = new URL(
  '../server/api/admin/canvas/assessment-examiner-course.post.js',
  import.meta.url,
)

test('course allocation endpoint authorizes admins before invoking the service RPC', async () => {
  const source = await readFile(endpointPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const rpcCall = source.indexOf("service.rpc('set_canvas_assessment_examiner_course'")

  assert.notEqual(authorization, -1)
  assert.notEqual(rpcCall, -1)
  assert.ok(authorization < rpcCall)
})

test('course allocation endpoint validates Examiner, scope, course and assignment state', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /const examinerId = body\?\.examinerId/)
  assert.match(source, /UUID_PATTERN\.test\(examinerId\)/)
  assert.match(source, /assertCanvasAssessmentScope\(scope\)/)
  assert.match(source, /Number\.isSafeInteger\(canvasCourseId\)/)
  assert.match(source, /typeof assigned !== 'boolean'/)
  assert.match(source, /p_examiner_id: examinerId/)
  assert.match(source, /p_canvas_course_id: canvasCourseId/)
  assert.match(source, /p_actor_email: user\.email/)
})

test('course allocation endpoint delegates mutations without direct table writes', async () => {
  const source = await readFile(endpointPath, 'utf8')

  assert.match(source, /set_canvas_assessment_examiner_course/)
  assert.doesNotMatch(source, /\.from\(['"]canvas_assessment_examiner_courses['"]\)\s*\.(?:insert|upsert|update|delete)/)
  assert.doesNotMatch(source, /\.from\(['"]canvas_assessment_examiner_audit['"]\)\s*\.(?:insert|upsert|update|delete)/)
})

test('course allocation endpoint maps expected RPC errors', async () => {
  const source = await readFile(endpointPath, 'utf8')

  for (const code of ['P0002', '42501', '23505', '23514', '22023']) {
    assert.ok(source.includes(`code === '${code}'`), `Expected handling for ${code}`)
  }
})
