import test from 'node:test'
import { canvasGradeMatches, isAmbiguousCanvasPublishError } from '../server/utils/canvasGradePublishState.js'
import assert from 'node:assert/strict'
import {
  CANVAS_AI_RESULT_SCHEMA,
  normalizeCanvasRubric,
  requestOpenAiCanvasGrade,
  validateCanvasAiAssessment,
} from '../server/utils/canvasAiGrader.js'

const rubric = [
  {
    id: 'criterion-1',
    description: 'Problem analysis',
    long_description: 'Identify the problem and explain its context.',
    ratings: [
      { description: 'Needs work', points: 0 },
      { description: 'Developing', points: 2 },
      { description: 'Excellent', points: 4 },
    ],
  },
  {
    id: 'criterion-2',
    description: 'Proposed solution',
    points: 6,
    ratings: [
      { description: 'Needs work', points: 0 },
      { description: 'Excellent', points: 6 },
    ],
  },
]

const assessment = {
  generated_criteria: [],
  criterion_feedback: [
    { criterion_id: 'criterion-1', criterion_name: 'Problem analysis', score: 3, max_score: 4, evidence: 'The opening paragraph defines the issue.', feedback: 'Add context and impact.', confidence: 'high' },
    { criterion_id: 'criterion-2', criterion_name: 'Proposed solution', score: 5, max_score: 6, evidence: 'The final section proposes a solution.', feedback: 'Explain implementation trade-offs.', confidence: 'medium' },
  ],
  overall_feedback: 'A strong submission with room for more detail.',
  rationale: 'The evidence meets most rubric expectations.',
}

function mockResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

test('normalizes Canvas rubric criteria and maximum scores', () => {
  const normalized = normalizeCanvasRubric(rubric)
  assert.deepEqual(normalized.map((item) => item.maxScore), [4, 6])
  assert.equal(normalized[0].id, 'criterion-1')
})

test('rejects missing rubric criteria', () => {
  assert.throws(() => normalizeCanvasRubric([]), /no captured Canvas rubric/i)
})

test('validates every criterion and calculates the suggested score', () => {
  const result = validateCanvasAiAssessment(assessment, rubric)
  assert.equal(result.suggested_score, 8)
  assert.equal(result.suggested_grade, null)
  assert.equal(result.criterion_feedback.length, 2)
})

test('rejects missing, duplicate or out-of-range criterion scores', () => {
  assert.throws(() => validateCanvasAiAssessment({ ...assessment, criterion_feedback: assessment.criterion_feedback.slice(0, 1) }, rubric), /score every criterion exactly once/i)
  assert.throws(() => validateCanvasAiAssessment({ ...assessment, criterion_feedback: assessment.criterion_feedback.map((item, index) => index ? item : { ...item, score: 5 }) }, rubric), /out-of-range/i)
})

test('uses Responses API JSON Schema and parses mocked output without network access', async () => {
  let request
  const result = await requestOpenAiCanvasGrade({
    apiKey: 'test-key',
    model: 'test-model',
    attempt: { attempt: 1, submitted_at: '2026-11-28T10:00:00Z', body: 'The submission contains evidence.', attachments: [] },
    assignment: { name: 'Test assignment', points_possible: 10 },
    rubric,
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) }
      return mockResponse({
        id: 'resp_test',
        status: 'completed',
        model: 'test-model',
        output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(assessment) }] }],
        usage: { input_tokens: 100, output_tokens: 50 },
      })
    },
  })

  assert.equal(request.url, 'https://api.openai.com/v1/responses')
  assert.equal(request.options.headers.Authorization, 'Bearer test-key')
  assert.ok(request.options.signal instanceof AbortSignal)
  assert.equal(request.body.store, false)
  assert.equal(request.body.text.format.type, 'json_schema')
  assert.deepEqual(request.body.text.format.schema, CANVAS_AI_RESULT_SCHEMA)
  assert.equal(result.assessment.suggested_score, 8)
  assert.equal(result.model, 'test-model')
})

test('does not grade attachment-only submissions as if file contents were read', async () => {
  await assert.rejects(() => requestOpenAiCanvasGrade({
    apiKey: 'test-key', model: 'test-model', attempt: { body: '', attachments: [{ filename: 'report.pdf', download_status: 'archived' }] },
    assignment: {}, rubric, fetchImpl: async () => { throw new Error('network should not be called') },
  }), /No readable submission text or visual attachment evidence is available/i)
})

test('marks OpenAI rate limits as retryable', async () => {
  await assert.rejects(() => requestOpenAiCanvasGrade({
    apiKey: 'test-key', model: 'test-model', attempt: { body: 'submission text' }, assignment: {}, rubric,
    fetchImpl: async () => mockResponse({ error: { message: 'Rate limited' } }, 429),
  }), (error) => error.message === 'Rate limited' && error.retryable === true)
})


test('does not retry an incomplete OpenAI response', async () => {
  await assert.rejects(() => requestOpenAiCanvasGrade({
    apiKey: 'test-key', model: 'test-model', attempt: { body: 'submission text' }, assignment: {}, rubric,
    fetchImpl: async () => mockResponse({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
  }), (error) => error.retryable === false && /incomplete/i.test(error.message))
})

test('does not retry an OpenAI refusal', async () => {
  await assert.rejects(() => requestOpenAiCanvasGrade({
    apiKey: 'test-key', model: 'test-model', attempt: { body: 'submission text' }, assignment: {}, rubric,
    fetchImpl: async () => mockResponse({
      status: 'completed',
      output: [{ type: 'message', status: 'completed', content: [{ type: 'refusal', refusal: 'Cannot grade this request.' }] }],
    }),
  }), (error) => error.retryable === false && /refused/i.test(error.message))
})


test('treats network failures, timeouts, and Canvas 5xx responses as uncertain publish outcomes', () => {
  assert.equal(isAmbiguousCanvasPublishError(new Error('socket hang up')), true)
  assert.equal(isAmbiguousCanvasPublishError({ name: 'AbortError' }), true)
  assert.equal(isAmbiguousCanvasPublishError({ name: 'TimeoutError' }), true)
  assert.equal(isAmbiguousCanvasPublishError({ statusCode: 408 }), true)
  assert.equal(isAmbiguousCanvasPublishError({ statusCode: 503 }), true)
  assert.equal(isAmbiguousCanvasPublishError({ statusCode: 429 }), false)
  assert.equal(isAmbiguousCanvasPublishError({ statusCode: 400 }), false)
})

test('compares reconciled Canvas grades numerically or as letter grades', () => {
  assert.equal(canvasGradeMatches(8, '8.0'), true)
  assert.equal(canvasGradeMatches('A-', ' a- '), true)
  assert.equal(canvasGradeMatches(8, 7), false)
  assert.equal(canvasGradeMatches(null, null), false)
})


const rubricFreeAssignment = {
  name: 'Final Project Submission',
  descriptionText: 'Submit a project report explaining the problem, research, solution, implementation and evaluation.',
  points_possible: 10,
}

const rubricFreeAssessment = {
  generated_criteria: [
    { criterion_id: 'research', criterion_name: 'Research and problem analysis', max_score: 3, description: 'Quality of research and problem framing.' },
    { criterion_id: 'solution', criterion_name: 'Solution and implementation', max_score: 4, description: 'Quality and feasibility of the proposed solution.' },
    { criterion_id: 'evaluation', criterion_name: 'Evaluation and reflection', max_score: 3, description: 'Evidence of testing, evaluation and reflection.' },
  ],
  criterion_feedback: [
    { criterion_id: 'research', criterion_name: 'Research and problem analysis', score: 2, max_score: 3, evidence: 'The report identifies the problem and cites research.', feedback: 'Explain the research methodology in more detail.', confidence: 'high' },
    { criterion_id: 'solution', criterion_name: 'Solution and implementation', score: 3, max_score: 4, evidence: 'The report describes the implemented solution.', feedback: 'Discuss implementation trade-offs.', confidence: 'medium' },
    { criterion_id: 'evaluation', criterion_name: 'Evaluation and reflection', score: 2, max_score: 3, evidence: 'The report includes test results.', feedback: 'Add more critical reflection.', confidence: 'medium' },
  ],
  overall_feedback: 'A promising submission.',
  rationale: 'The available evidence supports the suggested scores.',
}

test('validates AI-generated criteria for a rubric-free assignment', () => {
  const result = validateCanvasAiAssessment(
    rubricFreeAssessment,
    null,
    rubricFreeAssignment,
  )

  assert.equal(result.criteria_source, 'ai_generated')
  assert.equal(result.suggested_score, 7)
  assert.equal(result.generated_criteria.length, 3)
  assert.equal(
    result.generated_criteria.reduce((sum, item) => sum + item.max_score, 0),
    10,
  )
  assert.equal(result.criterion_feedback.length, 3)
})

test('rejects AI-generated criteria whose maximum does not equal the assignment points', () => {
  const invalid = {
    ...rubricFreeAssessment,
    generated_criteria: rubricFreeAssessment.generated_criteria.map((item, index) =>
      index === 0 ? { ...item, max_score: 4 } : item,
    ),
  }

  assert.throws(
    () => validateCanvasAiAssessment(invalid, null, rubricFreeAssignment),
    /assignment maximum is 10/i,
  )
})

test('rejects duplicate AI-generated criterion IDs', () => {
  const invalid = {
    ...rubricFreeAssessment,
    generated_criteria: rubricFreeAssessment.generated_criteria.map((item, index) =>
      index === 1 ? { ...item, criterion_id: 'research' } : item,
    ),
  }

  assert.throws(
    () => validateCanvasAiAssessment(invalid, null, rubricFreeAssignment),
    /duplicate ID or name/i,
  )
})

test('rejects rubric-free grading without instructions or a valid point maximum', () => {
  assert.throws(
    () => validateCanvasAiAssessment(rubricFreeAssessment, null, {
      ...rubricFreeAssignment,
      descriptionText: '',
    }),
    /no Canvas rubric and no readable assignment instructions/i,
  )

  assert.throws(
    () => validateCanvasAiAssessment(rubricFreeAssessment, null, {
      ...rubricFreeAssignment,
      points_possible: 0,
    }),
    /no valid positive point maximum/i,
  )
})

test('does not allow generated criteria to replace an available Canvas rubric', () => {
  assert.throws(
    () => validateCanvasAiAssessment({
      ...assessment,
      generated_criteria: rubricFreeAssessment.generated_criteria,
    }, rubric, rubricFreeAssignment),
    /must not replace or generate criteria/i,
  )
})

test('sends extracted attachment text to OpenAI as submission evidence', async () => {
  let requestBody

  const result = await requestOpenAiCanvasGrade({
    apiKey: 'test-key',
    model: 'test-model',
    attempt: {
      attempt: 1,
      body: '',
      attachments: [{ filename: 'report.txt', download_status: 'archived' }],
    },
    assignment: {
      name: 'Evidence test',
      points_possible: 10,
    },
    rubric,
    evidenceText: 'FILE: report.txt\nThe project identifies the problem and evaluates the solution.',
    evidenceFiles: [
      { filename: 'report.txt', status: 'extracted', message: null },
    ],
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body)
      return mockResponse({
        id: 'resp_evidence',
        status: 'completed',
        model: 'test-model',
        output: [{
          type: 'message',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(assessment) }],
        }],
      })
    },
  })

  const submittedInput = JSON.parse(requestBody.input)

  assert.match(
    submittedInput.submission.extracted_attachment_evidence,
    /identifies the problem and evaluates the solution/i,
  )
  assert.equal(submittedInput.submission.attachment_extraction[0].status, 'extracted')
  assert.equal(result.assessment.suggested_score, 8)
})


test('sends scanned PDF visual evidence to Responses API as an input_file', async () => {
  let requestBody

  await requestOpenAiCanvasGrade({
    apiKey: 'test-key',
    model: 'test-model',
    attempt: { attempt: 1, body: '', attachments: [{ filename: 'scanned.pdf' }] },
    assignment: { name: 'Scanned submission', points_possible: 10 },
    rubric,
    evidenceText: '',
    evidenceFiles: [
      { filename: 'scanned.pdf', status: 'visual_only', message: 'No selectable text.' },
    ],
    visualEvidence: [{
      filename: 'scanned.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF-test').toString('base64'),
      byteLength: 9,
    }],
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body)
      return mockResponse({
        id: 'resp_visual_pdf',
        status: 'completed',
        model: 'test-model',
        output: [{
          type: 'message',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(assessment) }],
        }],
      })
    },
  })

  assert.ok(Array.isArray(requestBody.input))
  const content = requestBody.input[0].content
  assert.equal(content[0].type, 'input_text')
  assert.equal(content[1].type, 'input_file')
  assert.equal(content[1].filename, 'scanned.pdf')
  assert.match(content[1].file_data, /^data:application\/pdf;base64,/)
})

test('sends embedded and standalone images to Responses API as high-detail input_image parts', async () => {
  let requestBody

  await requestOpenAiCanvasGrade({
    apiKey: 'test-key',
    model: 'test-model',
    attempt: { attempt: 1, body: '', attachments: [{ filename: 'diagram.png' }] },
    assignment: { name: 'Visual submission', points_possible: 10 },
    rubric,
    evidenceText: '',
    evidenceFiles: [
      { filename: 'report.docx', status: 'visual_only', message: 'Image evidence extracted.' },
    ],
    visualEvidence: [{
      filename: 'report.docx:word/media/diagram.png',
      kind: 'image',
      mimeType: 'image/png',
      data: Buffer.from('png-test').toString('base64'),
      byteLength: 8,
    }],
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body)
      return mockResponse({
        id: 'resp_visual_image',
        status: 'completed',
        model: 'test-model',
        output: [{
          type: 'message',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(assessment) }],
        }],
      })
    },
  })

  assert.ok(Array.isArray(requestBody.input))
  const imagePart = requestBody.input[0].content[1]
  assert.equal(imagePart.type, 'input_image')
  assert.equal(imagePart.detail, 'high')
  assert.match(imagePart.image_url, /^data:image\/png;base64,/)
})

test('rejects unsupported visual MIME types and malformed Base64', async () => {
  const invalidEvidence = [
    {
      filename: 'unsafe.svg',
      kind: 'image',
      mimeType: 'image/svg+xml',
      data: Buffer.from('<svg></svg>').toString('base64'),
    },
    {
      filename: 'malformed.png',
      kind: 'image',
      mimeType: 'image/png',
      data: 'not-base64!',
    },
  ]

  for (const item of invalidEvidence) {
    let networkCalled = false

    await assert.rejects(() => requestOpenAiCanvasGrade({
      apiKey: 'test-key',
      model: 'test-model',
      attempt: { body: '' },
      assignment: {},
      rubric,
      evidenceText: '',
      visualEvidence: [item],
      fetchImpl: async () => {
        networkCalled = true
        throw new Error('Network should not be called.')
      },
    }), /No readable submission text or visual attachment evidence is available/i)

    assert.equal(networkCalled, false)
  }
})

test('does not treat unreadable attachment metadata as submission evidence', async () => {
  let networkCalled = false

  await assert.rejects(() => requestOpenAiCanvasGrade({
    apiKey: 'test-key',
    model: 'test-model',
    attempt: {
      body: '',
      attachments: [{ filename: 'scanned-report.pdf', download_status: 'archived' }],
    },
    assignment: rubricFreeAssignment,
    rubric: null,
    evidenceText: '',
    evidenceFiles: [
      { filename: 'scanned-report.pdf', status: 'no_extractable_text', message: 'No text found.' },
    ],
    fetchImpl: async () => {
      networkCalled = true
      throw new Error('Network should not be called.')
    },
  }), /No readable submission text or visual attachment evidence is available/i)

  assert.equal(networkCalled, false)
})
