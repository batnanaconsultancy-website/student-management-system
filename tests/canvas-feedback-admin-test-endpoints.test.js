import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { downloadPrivateCanvasAttachment } from '../server/utils/canvasPrivateAttachmentDownload.js'

const attempt = {
  canvas_course_id: 439,
  canvas_assignment_id: 6448,
  canvas_student_id: 12345,
  attempt: 1,
}

const storagePath = '439/6448/12345/1/submission.txt'

function makeService({ signedUrl = 'https://storage.invalid/signed-file', error = null } = {}) {
  const calls = []
  const service = {
    storage: {
      from(bucket) {
        calls.push({ bucket })
        return {
          async createSignedUrl(path, expiresIn) {
            calls.push({ path, expiresIn })
            return { data: signedUrl ? { signedUrl } : null, error }
          },
        }
      },
    },
  }
  return { service, calls }
}

function makeResponse(chunks, contentLength = null) {
  const headers = new Headers()
  if (contentLength !== null) headers.set('content-length', String(contentLength))

  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Uint8Array.from(chunk))
      controller.close()
    },
  }), { status: 200, headers })
}

test('downloads a valid private attachment as a bounded buffer', async () => {
  const { service, calls } = makeService()
  let fetchUrl
  let fetchOptions

  const result = await downloadPrivateCanvasAttachment({
    service,
    storagePath,
    attempt,
    maxBytes: 100,
    fetchImpl: async (url, options) => {
      fetchUrl = url
      fetchOptions = options
      return makeResponse([Buffer.from('private '), Buffer.from('evidence')], 16)
    },
  })

  assert.equal(result.toString(), 'private evidence')
  assert.equal(fetchUrl, 'https://storage.invalid/signed-file')
  assert.ok(fetchOptions.signal instanceof AbortSignal)
  assert.deepEqual(calls, [
    { bucket: 'canvas-submission-evidence' },
    { path: storagePath, expiresIn: 60 },
  ])
})

test('rejects a stream that exceeds the byte limit even without Content-Length', async () => {
  const { service } = makeService()

  await assert.rejects(
    downloadPrivateCanvasAttachment({
      service,
      storagePath,
      attempt,
      maxBytes: 5,
      fetchImpl: async () => makeResponse([
        Buffer.from('123'),
        Buffer.from('456'),
      ]),
    }),
    (error) => error.statusCode === 413,
  )
})

test('rejects an oversized Content-Length before reading the body', async () => {
  const { service } = makeService()
  let bodyCancelled = false

  await assert.rejects(
    downloadPrivateCanvasAttachment({
      service,
      storagePath,
      attempt,
      maxBytes: 5,
      fetchImpl: async () => ({
        ok: true,
        headers: new Headers({ 'content-length': '6' }),
        body: {
          async cancel() {
            bodyCancelled = true
          },
        },
      }),
    }),
    (error) => error.statusCode === 413,
  )

  assert.equal(bodyCancelled, true)
})

test('rejects a storage path belonging to a different attempt before signing it', async () => {
  const { service, calls } = makeService()

  await assert.rejects(
    downloadPrivateCanvasAttachment({
      service,
      storagePath: '439/6448/12345/2/submission.txt',
      attempt,
      fetchImpl: async () => {
        throw new Error('Fetch must not be called')
      },
    }),
    (error) => error.statusCode === 403,
  )

  assert.deepEqual(calls, [])
})

test('maps signed URL creation failures to a gateway error', async () => {
  const { service } = makeService({ error: new Error('Storage unavailable') })

  await assert.rejects(
    downloadPrivateCanvasAttachment({
      service,
      storagePath,
      attempt,
      fetchImpl: async () => {
        throw new Error('Fetch must not be called')
      },
    }),
    (error) => error.statusCode === 502,
  )
})

test('claims the reflection cooldown before starting evidence extraction', async () => {
  const source = await readFile(
    new URL('../server/api/admin/canvas-feedback-test/[attemptId].post.js', import.meta.url),
    'utf8',
  )

  const cooldownPosition = source.indexOf(
    "service.rpc(\n    'claim_canvas_feedback_admin_test_reflection_cooldown'",
  )
  const extractionPosition = source.indexOf('extractCanvasSubmissionEvidence({')

  assert.notEqual(cooldownPosition, -1, 'cooldown RPC should exist')
  assert.notEqual(extractionPosition, -1, 'evidence extraction should exist')
  assert.ok(
    cooldownPosition < extractionPosition,
    'cooldown must be claimed before evidence extraction',
  )

  const cooldownGuardPosition = source.indexOf(
    'if (!cooldown || cooldown.allowed !== true)',
  )
  assert.ok(cooldownGuardPosition > cooldownPosition)
  assert.ok(
    cooldownGuardPosition < extractionPosition,
    'a rejected cooldown must exit before evidence extraction',
  )
})
