import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  requestCanvasStudentReflection,
  STUDENT_REFLECTION_SCHEMA,
} from '../server/utils/canvasStudentReflection.js'

function mockResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

const feedback = {
  overall_summary: 'Your submission establishes a useful starting point.',
  strengths: [
    {
      point: 'The problem is clearly introduced.',
      evidence: 'The opening section identifies the problem.',
    },
  ],
  improvement_areas: [
    {
      area: 'Explain how the research informed your decisions.',
      evidence: 'The research section lists sources but does not connect them to the design.',
      why_it_matters: 'Readers need to understand how evidence shaped the work.',
    },
  ],
  reflective_questions: [
    'Which research finding most influenced your approach, and why?',
  ],
  next_steps: [
    'Review the research section and identify where each finding influenced a decision.',
  ],
  evidence_limitations: [],
}

test('uses a separate formative-feedback Responses API schema', async () => {
  let request

  const result = await requestCanvasStudentReflection({
    apiKey: 'test-key',
    model: 'test-model',
    assignment: {
      name: 'Final Project',
      descriptionText: 'Explain the problem and evaluate your project.',
    },
    attempt: {
      attempt: 1,
      submitted_at: '2026-12-01T10:00:00Z',
      body: 'The opening section identifies the problem.',
    },
    fetchImpl: async (url, options) => {
      request = {
        url,
        options,
        body: JSON.parse(options.body),
      }

      return mockResponse({
        id: 'resp_student_test',
        status: 'completed',
        model: 'test-model',
        output: [{
          type: 'message',
          content: [{
            type: 'output_text',
            text: JSON.stringify(feedback),
          }],
        }],
      })
    },
  })

  assert.equal(request.url, 'https://api.openai.com/v1/responses')
  assert.equal(request.options.headers.Authorization, 'Bearer test-key')
  assert.equal(request.body.store, false)
  assert.equal(request.body.text.format.name, 'canvas_student_reflection')
  assert.deepEqual(
    request.body.text.format.schema,
    STUDENT_REFLECTION_SCHEMA,
  )
  assert.equal(result.feedback.strengths.length, 1)
  assert.equal(result.feedback.improvementAreas.length, 1)
  assert.equal(result.feedback.reflectiveQuestions.length, 1)
  assert.equal(result.model, 'test-model')
})

test('does not generate feedback from attachment names without readable evidence', async () => {
  await assert.rejects(
    () => requestCanvasStudentReflection({
      apiKey: 'test-key',
      model: 'test-model',
      assignment: {},
      attempt: {
        body: '',
        attachments: [{
          filename: 'project.pdf',
          download_status: 'archived',
        }],
      },
      evidenceFiles: [{
        filename: 'project.pdf',
        status: 'unreadable',
      }],
      fetchImpl: async () => {
        throw new Error('Network request must not be made')
      },
    }),
    /no readable submission text/i,
  )
})


test('sends scanned PDF evidence as a Responses API input_file', async () => {
  let request
  const pdfData = readFileSync(new URL('./fixtures/sample.pdf', import.meta.url)).toString('base64')

  await requestCanvasStudentReflection({
    apiKey: 'test-key',
    model: 'test-model',
    assignment: { name: 'Final Project' },
    attempt: { body: '' },
    visualEvidence: [{
      filename: 'scan.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      data: pdfData,
    }],
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body)
      return mockResponse({
        status: 'completed',
        output: [{
          type: 'message',
          content: [{
            type: 'output_text',
            text: JSON.stringify(feedback),
          }],
        }],
      })
    },
  })

  const content = request.input[0].content
  assert.equal(content[0].type, 'input_text')
  const submittedInput = JSON.parse(content[0].text)
  assert.deepEqual(submittedInput.submission.visual_evidence, [{
    index: 1,
    filename: 'scan.pdf',
    kind: 'pdf',
    mime_type: 'application/pdf',
  }])
  assert.equal(content[1].type, 'input_file')
  assert.equal(content[1].filename, 'scan.pdf')
  assert.equal(content[1].file_data, `data:application/pdf;base64,${pdfData}`)
  assert.equal(content[0].text.includes(pdfData), false)
})

test('sends image evidence as a high-detail Responses API input_image', async () => {
  let request
  const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pXcAAAAASUVORK5CYII='

  await requestCanvasStudentReflection({
    apiKey: 'test-key',
    model: 'test-model',
    assignment: {},
    attempt: { body: '' },
    visualEvidence: [{
      filename: 'page.png',
      kind: 'image',
      mimeType: 'image/png',
      data: imageData,
    }],
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body)
      return mockResponse({
        status: 'completed',
        output: [{
          type: 'message',
          content: [{
            type: 'output_text',
            text: JSON.stringify(feedback),
          }],
        }],
      })
    },
  })

  const imageInput = request.input[0].content[1]
  assert.equal(imageInput.type, 'input_image')
  assert.equal(imageInput.detail, 'high')
  assert.equal(imageInput.image_url, `data:image/png;base64,${imageData}`)
})

test('ignores malformed or unsupported visual evidence when no readable text exists', async () => {
  await assert.rejects(
    () => requestCanvasStudentReflection({
      apiKey: 'test-key',
      model: 'test-model',
      assignment: {},
      attempt: { body: '' },
      visualEvidence: [
        {
          filename: 'bad.pdf',
          kind: 'pdf',
          mimeType: 'application/pdf',
          data: 'not-valid-base64!',
        },
        {
          filename: 'unsupported.svg',
          kind: 'image',
          mimeType: 'image/svg+xml',
          data: Buffer.from('<svg/>').toString('base64'),
        },
      ],
      fetchImpl: async () => {
        throw new Error('Network request must not be made')
      },
    }),
    /no readable submission text/i,
  )
})

test('rejects missing feedback fields', async () => {
  await assert.rejects(
    () => requestCanvasStudentReflection({
      apiKey: 'test-key',
      model: 'test-model',
      assignment: {},
      attempt: { body: 'Submission evidence.' },
      fetchImpl: async () => mockResponse({
        status: 'completed',
        output: [{
          type: 'message',
          content: [{
            type: 'output_text',
            text: JSON.stringify({
              ...feedback,
              reflective_questions: null,
            }),
          }],
        }],
      }),
    }),
    /reflective_questions/i,
  )
})

test('marks OpenAI rate limits as retryable', async () => {
  await assert.rejects(
    () => requestCanvasStudentReflection({
      apiKey: 'test-key',
      model: 'test-model',
      assignment: {},
      attempt: { body: 'Submission evidence.' },
      fetchImpl: async () => mockResponse({
        error: { message: 'Rate limited' },
      }, 429),
    }),
    (error) => error.message === 'Rate limited' && error.retryable === true,
  )
})

test('does not expose grading or scoring fields in the feedback schema', () => {
  const serialized = JSON.stringify(STUDENT_REFLECTION_SCHEMA)

  assert.doesNotMatch(serialized, /score|grade|points|rubric|criterion/i)
})
