import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const bulkPath = new URL('../server/api/admin/canvas/assessment-examiner-bulk-assign.post.js', import.meta.url)
const historyPath = new URL('../server/api/admin/canvas/assessment-examiner-history.get.js', import.meta.url)

test('bulk allocation authorizes admins before service-role RPC access', async () => {
  const source = await readFile(bulkPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const service = source.indexOf('serverSupabaseServiceRole(event)')
  const rpc = source.indexOf("service.rpc('bulk_set_canvas_assessment_examiner_assignments'")

  assert.notEqual(authorization, -1)
  assert.ok(service > authorization)
  assert.ok(rpc > service)
})

test('bulk allocation validates Examiner, scope, course and actor identity', async () => {
  const source = await readFile(bulkPath, 'utf8')

  assert.match(source, /UUID_PATTERN\.test\(body\.examinerId\)/)
  assert.match(source, /assertCanvasAssessmentScope\(body\?\.scope\)/)
  assert.match(source, /Number\.isSafeInteger\(body\?\.canvasCourseId\)/)
  assert.match(source, /if \(!user\?\.email\)/)
  assert.match(source, /p_examiner_id: body\.examinerId/)
  assert.match(source, /p_scope: body\.scope/)
  assert.match(source, /p_canvas_course_id: body\.canvasCourseId/)
  assert.match(source, /p_actor_email: user\.email/)
})

test('history report authorizes admins before service-role reads', async () => {
  const source = await readFile(historyPath, 'utf8')
  const authorization = source.indexOf('await requireCanvasAssessmentAdmin(event, userClient)')
  const service = source.indexOf('serverSupabaseServiceRole(event)')

  assert.notEqual(authorization, -1)
  assert.ok(service > authorization)
})

test('history report reads allocation, audit and declaration records without mutations', async () => {
  const source = await readFile(historyPath, 'utf8')

  for (const table of [
    'canvas_assessment_examiner_courses',
    'canvas_assessment_examiner_assignments',
    'canvas_assessment_examiner_audit',
    'canvas_examiner_completion_declarations',
  ]) {
    assert.ok(source.includes(`'${table}'`), `Expected report to read ${table}`)
  }

  assert.doesNotMatch(
    source,
    /\.from\(['"][^'"]+['"]\)\s*\.(?:insert|upsert|update|delete)\s*\(/,
  )
})

test('live progress uses latest submissions and current enabled assessment allocations', async () => {
  const source = await readFile(historyPath, 'utf8')

  assert.match(source, /row\.is_enabled === true/)
  assert.match(source, /row\.is_assessment === true/)
  assert.match(source, /q => q\.eq\('is_latest', true\)/)
  assert.match(source, /row\?\.status === 'approved'/)
  assert.match(source, /row\.status === 'published'/)
  assert.match(source, /remainingCount: Math\.max\(eligible\.length - approved\.length, 0\)/)
})

test('completion declarations are returned as stored snapshots', async () => {
  const source = await readFile(historyPath, 'utf8')

  assert.match(source, /readAll\(service, 'canvas_examiner_completion_declarations'/)
  assert.match(source, /eligible_count,graded_count,remaining_count,published_count,explanation/)
  assert.doesNotMatch(source, /UPDATE\s+canvas_examiner_completion_declarations/i)
})
