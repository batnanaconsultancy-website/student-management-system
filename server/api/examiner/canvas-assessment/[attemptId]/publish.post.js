import { randomUUID } from 'node:crypto'
import { createError, readBody } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAttempt } from '~/server/utils/canvasAssessmentAccess'
import { getCanvasSubmissionGrade, publishCanvasGrade } from '~/server/utils/canvasApi'
import { canvasGradeMatches, isAmbiguousCanvasPublishError } from '~/server/utils/canvasGradePublishState'
import { writeAuditLog } from '~/server/utils/auditLog'

const RECONCILIATION_AFTER_MS = 2 * 60 * 1000

async function recordPublishAudit(service, job, examinerEmail, attempt, review, postedGrade, event) {
  if (job.audit_logged_at) return { auditPending: false }

  const audit = await writeAuditLog(
    service,
    examinerEmail,
    'publish_canvas_examiner_approved_grade',
    'canvas_submission_attempt',
    attempt.id,
    { review_id: review.id, publish_job_id: job.id, posted_grade: postedGrade },
    event,
    `canvas-grade-publish:${job.id}`,
  )

  const now = new Date().toISOString()
  const { error } = await service
    .from('canvas_grade_publish_jobs')
    .update({
      audit_logged_at: audit?.success ? now : null,
      audit_error: audit?.success ? null : String(audit?.error || 'Audit log write failed').slice(0, 4000),
      updated_at: now,
    })
    .eq('id', job.id)

  return {
    auditPending: !audit?.success || Boolean(error),
    auditError: error?.message || audit?.error || null,
  }
}

async function markPublished(service, jobId, lockToken, canvasResponse) {
  const { data, error } = await service
    .from('canvas_grade_publish_jobs')
    .update({
      status: 'published',
      published_at: new Date().toISOString(),
      canvas_grade_response: canvasResponse,
      locked_at: null,
      locked_by: null,
      last_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', jobId)
    .eq('status', 'processing')
    .eq('locked_by', lockToken)
    .select('id, status, created_at, published_at, canvas_grade_response, audit_logged_at, audit_error')
    .maybeSingle()

  if (error) throw error
  if (!data) {
    throw new Error('Publication lock was lost before SIS could confirm the Canvas result.')
  }
  return data
}

async function releaseForReconciliation(service, jobId, lockToken, message) {
  const { data, error } = await service
    .from('canvas_grade_publish_jobs')
    .update({
      status: 'reconciliation_required',
      last_error: String(message || 'Canvas publication requires reconciliation.').slice(0, 4000),
      locked_at: null,
      locked_by: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', jobId)
    .eq('status', 'processing')
    .eq('locked_by', lockToken)
    .select('id')
    .maybeSingle()

  if (error) throw error
  return Boolean(data)
}

export default defineEventHandler(async (event) => {
  const supabase = await serverSupabaseClient(event)
  const attemptId = getRouterParam(event, 'attemptId')
  const { attempt, examiner } = await requireCanvasAssessmentAttempt(event, supabase, attemptId)
  const body = await readBody(event)
  const reviewId = String(body?.reviewId || '')
  if (!reviewId) throw createError({ statusCode: 400, statusMessage: 'reviewId is required.' })

  const service = await serverSupabaseServiceRole(event)
  const { data: review, error: reviewError } = await service
    .from('canvas_examiner_reviews')
    .select('id, status, approved_score, approved_grade, examiner_feedback')
    .eq('id', reviewId)
    .eq('submission_attempt_id', attempt.id)
    .eq('examiner_id', examiner.id)
    .maybeSingle()

  if (reviewError) throw createError({ statusCode: 500, statusMessage: reviewError.message })
  if (!review || review.status !== 'approved') {
    throw createError({ statusCode: 409, statusMessage: 'Only an Examiner-approved grade can be published.' })
  }

  const postedGrade = review.approved_score ?? review.approved_grade
  if (postedGrade === null || postedGrade === undefined || postedGrade === '') {
    throw createError({ statusCode: 409, statusMessage: 'The approved review has no publishable score or grade.' })
  }

  const { data: student, error: studentError } = await service
    .from('canvas_students')
    .select('canvas_user_id')
    .eq('id', attempt.canvas_student_id)
    .maybeSingle()

  if (studentError) throw createError({ statusCode: 500, statusMessage: studentError.message })
  if (!student?.canvas_user_id) {
    throw createError({ statusCode: 404, statusMessage: 'Canvas student ID is missing.' })
  }

  // A unique token identifies this exact HTTP request, not merely the Examiner.
  const lockToken = `examiner:${examiner.id}:${randomUUID()}`

  const { data: publishState, error: publishStateError } = await service.rpc(
    'begin_canvas_grade_publish',
    {
      p_submission_attempt_id: attempt.id,
      p_review_id: review.id,
      p_examiner_id: examiner.id,
      p_requested_by: examiner.email,
      p_locked_by: lockToken,
    },
  )

  if (publishStateError) {
    const statusCode = publishStateError.code === '55000'
      ? 409
      : publishStateError.code === 'P0002'
        ? 404
        : publishStateError.code === '42501'
          ? 403
          : 500

    throw createError({
      statusCode,
      statusMessage: publishStateError.message || 'Could not begin Canvas grade publication.',
    })
  }

  const previous = publishState?.job
  const newlyCreated = publishState?.created === true

  if (!previous) {
    throw createError({
      statusCode: 500,
      statusMessage: 'The publication job was not returned by the database.',
    })
  }

  if (!newlyCreated && previous.status === 'published') {
    const auditState = await recordPublishAudit(
      service, previous, examiner.email, attempt, review, postedGrade, event,
    )
    return { data: previous, alreadyPublished: true, ...auditState }
  }

  let job
  let needsReconciliation = !newlyCreated

  if (newlyCreated) {
    // The begin RPC created this job with our unique token already installed.
    if (previous.status !== 'processing' || previous.locked_by !== lockToken) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The initial publication lock could not be confirmed.',
      })
    }
    job = previous
  } else {
    if (!['queued', 'processing', 'reconciliation_required'].includes(previous.status)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The publication job is not in a claimable state.',
      })
    }

    if (previous.status !== 'reconciliation_required') {
      const lockTime = previous.locked_at ? new Date(previous.locked_at).getTime() : 0
      if (Date.now() - lockTime < RECONCILIATION_AFTER_MS) {
        throw createError({
          statusCode: 409,
          statusMessage: 'A publish operation is still in progress. Retry after its status can be reconciled.',
        })
      }
    }

    // Atomic claim occurs before any Canvas reconciliation request.
    const staleBefore = new Date(Date.now() - RECONCILIATION_AFTER_MS).toISOString()
    const { data: claimState, error: claimError } = await service.rpc(
      'claim_canvas_grade_publish_reconciliation',
      {
        p_job_id: previous.id,
        p_locked_by: lockToken,
        p_stale_before: staleBefore,
      },
    )

    if (claimError) {
      throw createError({
        statusCode: 500,
        statusMessage: claimError.message || 'Could not claim the publication for reconciliation.',
      })
    }

    if (claimState?.claimed !== true || !claimState?.job) {
      throw createError({
        statusCode: 409,
        statusMessage: previous.attempts >= previous.max_attempts
          ? 'The publication has exhausted its retry limit and requires administrator intervention.'
          : 'Another request owns this publication or it is no longer eligible for reconciliation.',
      })
    }

    job = claimState.job
    if (job.locked_by !== lockToken || job.status !== 'processing') {
      throw createError({
        statusCode: 409,
        statusMessage: 'The reconciliation lock could not be confirmed.',
      })
    }
  }

  if (needsReconciliation) {
    let currentSubmission

    try {
      currentSubmission = await getCanvasSubmissionGrade(
        attempt.canvas_course_id,
        attempt.canvas_assignment_id,
        student.canvas_user_id,
      )
    } catch (error) {
      try {
        await releaseForReconciliation(
          service,
          job.id,
          lockToken,
          `Canvas reconciliation failed: ${String(error.message || error).slice(0, 3500)}`,
        )
      } catch {
        // If the lock was lost, the new owner is responsible for recovery.
      }

      throw createError({
        statusCode: 502,
        statusMessage: 'Canvas publication outcome is uncertain and could not be checked. No second grade was sent.',
      })
    }

    if (canvasGradeMatches(postedGrade, currentSubmission?.posted_grade)) {
      let completed
      try {
        completed = await markPublished(service, job.id, lockToken, currentSubmission)
      } catch {
        throw createError({
          statusCode: 502,
          statusMessage: 'Canvas already has the approved grade, but SIS could not confirm publication. Reconciliation is still required.',
        })
      }

      const auditState = await recordPublishAudit(
        service, completed, examiner.email, attempt, review, postedGrade, event,
      )
      return { data: completed, reconciled: true, ...auditState }
    }
  }

  let canvasResponse
  try {
    canvasResponse = await publishCanvasGrade(
      attempt.canvas_course_id,
      attempt.canvas_assignment_id,
      student.canvas_user_id,
      postedGrade,
      review.examiner_feedback,
    )
  } catch (error) {
    const ambiguous = isAmbiguousCanvasPublishError(error)

    try {
      const { data: updated, error: updateError } = await service
        .from('canvas_grade_publish_jobs')
        .update({
          status: ambiguous ? 'reconciliation_required' : 'failed',
          last_error: String(error.message || 'Canvas grade publish failed').slice(0, 4000),
          locked_at: null,
          locked_by: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id)
        .eq('status', 'processing')
        .eq('locked_by', lockToken)
        .select('id')
        .maybeSingle()

      if (updateError) throw updateError
      // No matching row means this request lost ownership. Do not overwrite
      // whatever state the current owner has established.
      if (!updated) {
        throw new Error('Publication lock was lost while handling the Canvas error.')
      }
    } catch {
      throw createError({
        statusCode: 502,
        statusMessage: 'Canvas publication failed or became uncertain, and this request no longer owns the publication lock. The current owner must reconcile it.',
      })
    }

    throw createError({
      statusCode: error.statusCode || 502,
      statusMessage: ambiguous
        ? 'Canvas may have accepted the grade, but the response was not confirmed. The operation is saved for reconciliation; do not submit another grade.'
        : error.message || 'Canvas grade publish failed.',
    })
  }

  let completed
  try {
    completed = await markPublished(service, job.id, lockToken, canvasResponse)
  } catch (error) {
    // Canvas accepted the grade. Only the current lock owner may move the
    // job into reconciliation_required. A later owner will check Canvas.
    try {
      await releaseForReconciliation(
        service,
        job.id,
        lockToken,
        `Canvas accepted the grade but SIS confirmation failed: ${String(error.message || error).slice(0, 3500)}`,
      )
    } catch {
      // Do not mutate a job that may now belong to another request.
    }

    throw createError({
      statusCode: 502,
      statusMessage: 'Canvas accepted the grade, but SIS could not confirm it. The operation requires reconciliation; it will not be blindly republished.',
    })
  }

  const auditState = await recordPublishAudit(
    service, completed, examiner.email, attempt, review, postedGrade, event,
  )

  return {
    data: completed,
    canvasResponse,
    ...auditState,
  }
})
