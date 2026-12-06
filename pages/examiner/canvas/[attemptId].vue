<script setup lang="ts">
definePageMeta({
  layout: 'examiner',
  middleware: ['examiner'],
})

const route = useRoute()
const { showError, showSuccess } = useNotifications()
const loading = ref(true)
const requesting = ref(false)
const savingReview = ref(false)
const publishing = ref(false)
const correctionRevision = ref(false)
const approvedScore = ref<number | null>(null)
const approvedGrade = ref('')
const examinerFeedback = ref('')
const criterionReviews = ref<any[]>([])
const criterionTotal = computed(() => {
  if (!criterionReviews.value.length) return null

  let total = 0
  for (const criterion of criterionReviews.value) {
    const rawScore = criterion.score
    if (
      rawScore === null ||
      rawScore === undefined ||
      (typeof rawScore === 'string' && rawScore.trim() === '')
    ) return null

    const score = Number(rawScore)
    const maximum = Number(criterion.max_score)
    if (
      !Number.isFinite(score) ||
      !Number.isFinite(maximum) ||
      score < 0 ||
      maximum < 0 ||
      score > maximum
    ) return null

    total += score
  }

  return total
})
const assessment = ref<any>(null)

async function loadAssessment() {
  loading.value = true
  try {
    const response: any = await $fetch(`/api/examiner/canvas-assessment/${route.params.attemptId}`)
    assessment.value = response?.data || null
    correctionRevision.value = false
    approvedScore.value =
      assessment.value?.latestReview?.review_score ??
      assessment.value?.latestReview?.approved_score ??
      assessment.value?.latestApprovedReview?.approved_score ??
      assessment.value?.latestResult?.suggested_score ??
      null

    approvedGrade.value =
      assessment.value?.latestReview?.review_grade ??
      assessment.value?.latestReview?.approved_grade ??
      assessment.value?.latestApprovedReview?.approved_grade ??
      assessment.value?.latestResult?.suggested_grade ??
      ''

    examinerFeedback.value =
      assessment.value?.latestReview?.examiner_feedback ??
      assessment.value?.latestApprovedReview?.examiner_feedback ??
      assessment.value?.latestResult?.overall_feedback ??
      ''

    const savedCriteria = assessment.value?.latestReview?.criterion_reviews
    const sourceCriteria = Array.isArray(savedCriteria) && savedCriteria.length
      ? savedCriteria
      : assessment.value?.latestResult?.criterion_feedback

    criterionReviews.value = Array.isArray(sourceCriteria)
      ? sourceCriteria.map((criterion: any) => ({
          criterion_id: criterion.criterion_id,
          criterion_name: criterion.criterion_name,
          max_score: criterion.max_score,
          score: criterion.score === null || criterion.score === undefined || criterion.score === ''
            ? null
            : Number(criterion.score),
          feedback: criterion.feedback ?? '',
          evidence: criterion.evidence ?? '',
          confidence: criterion.confidence ?? '',
          ai_score: criterion.ai_score ?? criterion.score,
          ai_feedback: criterion.ai_feedback ?? criterion.feedback ?? '',
        }))
      : []
  } catch (error: any) {
    showError('Could not load Canvas assessment', error?.data?.statusMessage || error.message)
  } finally {
    loading.value = false
  }
}

async function saveExaminerReview(status: 'draft' | 'approved') {
  const gradingResultId = correctionRevision.value
    ? assessment.value?.latestApprovedReview?.grading_result_id
    : assessment.value?.latestReview?.status === 'draft'
      ? assessment.value.latestReview.grading_result_id
      : assessment.value?.latestResult?.id

  if (!gradingResultId) {
    showError('Cannot save review', 'The grading result associated with this review is unavailable.')
    return
  }

  if (criterionReviews.value.length && criterionTotal.value === null) {
    showError(
      'Incomplete criterion review',
      'Enter a valid score within the permitted range for every criterion before saving or approving.',
    )
    return
  }

  savingReview.value = true
  try {
    await $fetch(`/api/examiner/canvas-assessment/${route.params.attemptId}/review`, {
      method: 'POST',
      body: {
        gradingResultId,
        status,
        score: criterionTotal.value ?? approvedScore.value,
        grade: approvedGrade.value,
        feedback: examinerFeedback.value,
        criterionReviews: criterionReviews.value.length
          ? criterionReviews.value.map((criterion: any) => ({
              criterion_id: criterion.criterion_id,
              score: criterion.score,
              feedback: criterion.feedback,
            }))
          : null,
      },
    })
    showSuccess(status === 'approved' ? 'Grade approved' : 'Review saved', status === 'approved'
      ? 'The approved grade is ready for explicit publishing to Canvas.'
      : 'Your Examiner review has been saved as a draft.')
    await loadAssessment()
  } catch (error: any) {
    showError('Could not save Examiner review', error?.data?.statusMessage || error.message)
  } finally {
    savingReview.value = false
  }
}

async function publishApprovedGrade() {
  if (!assessment.value?.latestApprovedReview?.id) return
  publishing.value = true
  try {
    const response: any = await $fetch(`/api/examiner/canvas-assessment/${route.params.attemptId}/publish`, {
      method: 'POST',
      body: { reviewId: assessment.value.latestApprovedReview.id },
    })

    if (response?.auditPending) {
      showSuccess(
        'Grade published to Canvas',
        'Canvas accepted the approved grade. The SIS audit record still needs reconciliation.',
      )
    } else {
      showSuccess('Grade published to Canvas', 'Canvas accepted the Examiner-approved grade.')
    }

    await loadAssessment()
  } catch (error: any) {
    showError('Could not publish grade', error?.data?.statusMessage || error.message)
  } finally {
    publishing.value = false
  }
}

async function requestAiGrading() {
  requesting.value = true
  try {
    const response: any = await $fetch(`/api/examiner/canvas-assessment/${route.params.attemptId}/grade`, {
      method: 'POST',
    })
    showSuccess('AI grading request queued', response?.data?.message || 'The request has been queued.')
    await loadAssessment()
  } catch (error: any) {
    showError('Could not queue AI grading', error?.data?.statusMessage || error.message)
  } finally {
    requesting.value = false
  }
}

function formatDate(value: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString()
}

onMounted(loadAssessment)
</script>

<template>
  <UDashboardPanel
    id="canvas-examiner-assessment"
    :ui="{
      root: 'h-full min-h-0 overflow-hidden',
      body: 'min-h-0 overflow-y-auto [&>*]:shrink-0',
    }"
  >
    <template #header>
      <UDashboardNavbar title="Canvas Assessment">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/examiner/dashboard" />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div v-if="loading" class="space-y-3">
        <USkeleton class="h-24 w-full" />
        <USkeleton class="h-48 w-full" />
      </div>
      <div v-else-if="!assessment" class="py-12 text-center text-muted">
        Assessment evidence is unavailable or you are not assigned to this assessment.
      </div>
      <template v-else>
        <UCard class="mb-4">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p class="text-xs text-muted uppercase tracking-wide">{{ assessment.scope === 'canvas_bachelor' ? 'Canvas Bachelor' : 'Canvas Masters' }}</p>
              <h2 class="text-lg font-semibold text-highlighted mt-1">{{ assessment.assignment?.name || 'Canvas assignment' }}</h2>
              <p class="text-sm text-muted mt-1">{{ assessment.course?.name }} · {{ assessment.student?.name || 'Canvas student' }}</p>
              <p class="text-xs text-muted mt-1">{{ assessment.student?.email }} · Attempt {{ assessment.attempt.attempt }} · Submitted {{ formatDate(assessment.attempt.submitted_at) }}</p>
            </div>
            <div class="flex flex-col items-end gap-2">
              <UBadge :color="assessment.attempt.is_latest ? 'success' : 'neutral'" variant="subtle">
                {{ assessment.attempt.is_latest ? 'Latest attempt' : 'Historical attempt' }}
              </UBadge>
              <UButton
                icon="i-lucide-sparkles"
                :loading="requesting"
                :disabled="['queued', 'processing', 'completed'].includes(assessment.latestJob?.status)"
                @click="requestAiGrading"
              >
                Request AI grading
              </UButton>
            </div>
          </div>
        </UCard>

        <UAlert
          color="info"
          variant="subtle"
          title="Examiner approval remains authoritative"
          description="AI output is an advisory suggestion only. It does not change the approved grade or publish anything to Canvas."
          class="mb-4"
        />

        <UCard v-if="assessment.assignment?.descriptionText" class="mb-4">
          <h3 class="font-semibold text-highlighted mb-2">Assignment instructions</h3>
          <div class="text-sm whitespace-pre-wrap">{{ assessment.assignment.descriptionText }}</div>
        </UCard>

        <UCard class="mb-4">
          <div class="flex items-center justify-between gap-3 mb-3">
            <h3 class="font-semibold text-highlighted">Submission evidence</h3>
            <UBadge color="neutral" variant="subtle">Captured {{ formatDate(assessment.attempt.captured_at) }}</UBadge>
          </div>
          <div v-if="assessment.attempt.bodyText" class="prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap">{{ assessment.attempt.bodyText }}</div>
          <p v-else class="text-sm text-muted">No text body was included in this Canvas attempt.</p>
          <p v-if="assessment.attempt.url" class="text-sm mt-3">
            <a :href="assessment.attempt.url" target="_blank" rel="noopener noreferrer" class="text-primary underline">Open submitted URL</a>
          </p>
          <div v-if="assessment.attempt.attachments?.length" class="mt-4 border-t border-default pt-3">
            <h4 class="text-sm font-medium text-highlighted mb-2">Attachments</h4>
            <div
              v-for="(file, fileIndex) in assessment.attempt.attachments"
              :key="`${file.id}-${file.filename}`"
              class="flex flex-wrap items-center justify-between gap-3 py-3 border-b border-default last:border-0"
            >
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium break-words">{{ file.display_name || file.filename }}</p>
                <p class="text-xs text-muted">
                  {{ file.content_type || 'File' }} · {{ file.size || 'Unknown size' }} bytes
                </p>
              </div>
              <div
                v-if="file.download_status === 'archived'"
                class="flex items-center gap-3 shrink-0"
              >
                <a
                  :href="`/api/examiner/canvas-assessment/${encodeURIComponent(String(route.params.attemptId))}/attachments/${fileIndex}`"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-sm text-primary underline"
                >Preview</a>
                <a
                  :href="`/api/examiner/canvas-assessment/${encodeURIComponent(String(route.params.attemptId))}/attachments/${fileIndex}?download=1`"
                  class="text-sm text-primary underline"
                >Download</a>
              </div>
              <UBadge v-else color="warning" variant="subtle">{{ file.download_status || 'Unavailable' }}</UBadge>
            </div>
          </div>
        </UCard>

        <UCard class="mb-4">
          <h3 class="font-semibold text-highlighted mb-3">Canvas rubric snapshot</h3>
          <div v-if="assessment.rubric?.rubric?.length" class="space-y-3">
            <div v-for="criterion in assessment.rubric.rubric" :key="criterion.id" class="border-b border-default pb-3 last:border-0">
              <div class="flex items-center justify-between gap-3">
                <p class="text-sm font-medium">{{ criterion.description || criterion.long_description || criterion.id }}</p>
                <span class="text-xs text-muted">{{ criterion.points }} points</span>
              </div>
              <p v-if="criterion.long_description" class="text-xs text-muted mt-1">{{ criterion.long_description }}</p>
              <div v-if="criterion.ratings?.length" class="mt-2 flex flex-wrap gap-2">
                <UBadge v-for="rating in criterion.ratings" :key="rating.id" color="neutral" variant="subtle">
                  {{ rating.description }} · {{ rating.points }}
                </UBadge>
              </div>
            </div>
            <p class="text-xs text-muted">Rubric version {{ assessment.rubric.version_hash?.slice(0, 12) }} · Captured {{ formatDate(assessment.rubric.captured_at) }}</p>
          </div>
          <p v-else class="text-sm text-muted">No Canvas rubric snapshot was available for this assignment.</p>
        </UCard>

        <UCard>
          <div class="flex items-center justify-between gap-3 mb-3">
            <h3 class="font-semibold text-highlighted">AI grading status</h3>
            <UBadge v-if="assessment.latestJob" :color="assessment.latestJob.status === 'completed' ? 'success' : assessment.latestJob.status === 'failed' ? 'error' : 'info'" variant="subtle">
              {{ assessment.latestJob.status }}
            </UBadge>
            <UBadge v-else color="neutral" variant="subtle">Not requested</UBadge>
          </div>
          <p v-if="assessment.latestJob?.last_error" class="text-sm text-error mb-3">{{ assessment.latestJob.last_error }}</p>
          <div v-if="assessment.latestResult" class="space-y-3">
            <UAlert
              :color="assessment.latestResult.raw_response?.criteria_source === 'ai_generated' ? 'warning' : 'info'"
              variant="subtle"
              :title="assessment.latestResult.raw_response?.criteria_source === 'ai_generated' ? 'AI-generated assessment criteria' : 'Canvas rubric assessment'"
              :description="assessment.latestResult.raw_response?.criteria_source === 'ai_generated'
                ? 'No official Canvas rubric was available. These provisional criteria were generated from the assignment instructions and are not an official Canvas rubric.'
                : 'This assessment used the rubric recorded from Canvas.'"
            />
            <div
              v-if="assessment.latestResult.raw_response?.criteria_source === 'ai_generated'
                && assessment.latestResult.raw_response?.generated_criteria?.length"
              class="rounded-lg border border-warning/40 p-3 space-y-3"
            >
              <div>
                <p class="text-sm font-semibold">Provisional assessment criteria</p>
                <p class="text-xs text-muted">
                  AI-generated from the assignment instructions. These are not an official Canvas rubric.
                </p>
              </div>
              <div
                v-for="(criterion, index) in assessment.latestResult.raw_response.generated_criteria"
                :key="criterion.id || index"
                class="rounded-md bg-elevated/40 p-3"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <p class="text-sm font-medium">
                    {{ criterion.name || `Criterion ${index + 1}` }}
                  </p>
                  <UBadge color="warning" variant="subtle">
                    {{ criterion.max_score }} points
                  </UBadge>
                </div>
                <p v-if="criterion.description" class="text-sm text-muted mt-2 whitespace-pre-wrap">
                  {{ criterion.description }}
                </p>
              </div>
            </div>
            <div class="flex flex-wrap gap-4">
              <div>
                <p class="text-xs text-muted">Suggested score</p>
                <p class="text-2xl font-semibold">{{ assessment.latestResult.suggested_score ?? '—' }}<span v-if="assessment.assignment?.points_possible" class="text-sm text-muted"> / {{ assessment.assignment.points_possible }}</span></p>
              </div>
              <div>
                <p class="text-xs text-muted">Model</p>
                <p class="text-sm font-medium">{{ assessment.latestResult.provider }} · {{ assessment.latestResult.model }}</p>
              </div>
            </div>
            <p v-if="assessment.latestResult.overall_feedback" class="text-sm whitespace-pre-wrap">{{ assessment.latestResult.overall_feedback }}</p>
            <div v-if="assessment.latestResult.raw_response?.evidence_extraction" class="rounded-lg border border-default p-3 space-y-2">
              <p class="text-sm font-semibold">Submission-file extraction</p>
              <p class="text-xs text-muted">
                {{ assessment.latestResult.raw_response.evidence_extraction.extracted_file_count }} file(s) with text extracted;
                {{ assessment.latestResult.raw_response.evidence_extraction.unreadable_file_count }} file(s) unavailable or not extractable.
              </p>
              <div
                v-for="(file, index) in assessment.latestResult.raw_response.evidence_extraction.files || []"
                :key="`${file.filename}-${index}`"
                class="text-xs"
              >
                <p class="font-medium">{{ file.filename }} — {{ file.status }}</p>
                <p v-if="file.message" class="text-muted">{{ file.message }}</p>
              </div>
            </div>
            <div v-if="assessment.latestResult.criterion_feedback?.length" class="space-y-2">
              <div v-for="(criterion, index) in assessment.latestResult.criterion_feedback" :key="criterion.criterion_id || index" class="rounded-lg bg-elevated/40 p-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <p class="text-sm font-medium">{{ criterion.criterion_name || `Criterion ${index + 1}` }}</p>
                  <UBadge color="neutral" variant="subtle">{{ criterion.score }} / {{ criterion.max_score }}</UBadge>
                </div>
                <p v-if="criterion.evidence" class="text-sm mt-2"><span class="font-medium">Evidence:</span> {{ criterion.evidence }}</p>
                <p v-if="criterion.feedback" class="text-sm text-muted mt-1">{{ criterion.feedback }}</p>
                <p v-if="criterion.confidence" class="text-xs text-muted mt-1">AI confidence: {{ criterion.confidence }}</p>
              </div>
            </div>
          </div>
          <p v-else class="text-sm text-muted">
            {{ assessment.latestJob ? 'The request is waiting for the AI grading worker/provider.' : 'No AI suggestion has been generated for this attempt.' }}
          </p>

          <div class="border-t border-default mt-4 pt-4">
            <div v-if="assessment.latestApprovedReview" class="space-y-3 mb-5">
              <div class="flex items-center justify-between gap-3">
                <div>
                  <p class="text-sm font-semibold text-highlighted">Latest Examiner-approved grade</p>
                  <p class="text-xs text-muted">
                    Approved {{ formatDate(assessment.latestApprovedReview.approved_at) }}
                  </p>
                </div>
                <UBadge color="success" variant="subtle">Approved</UBadge>
              </div>

              <p class="text-lg font-semibold">
                {{ assessment.latestApprovedReview.approved_score ?? assessment.latestApprovedReview.approved_grade }}
              </p>

              <p v-if="assessment.latestApprovedReview.examiner_feedback" class="text-sm text-muted whitespace-pre-wrap">
                {{ assessment.latestApprovedReview.examiner_feedback }}
              </p>

              <div v-if="assessment.latestPublishJob?.status === 'published'" class="space-y-1">
                <UBadge color="success" variant="subtle">Published to Canvas</UBadge>
                <p class="text-xs text-muted">
                  Publication job created {{ formatDate(assessment.latestPublishJob.created_at) }}.
                </p>
                <p v-if="assessment.latestPublishJob.audit_error" class="text-xs text-warning">
                  Publication succeeded, but audit reconciliation is pending.
                </p>
              </div>

              <div v-else class="space-y-1">
                <UButton
                  icon="i-lucide-upload"
                  :loading="publishing"
                  :disabled="['queued', 'processing'].includes(assessment.latestPublishJob?.status)"
                  @click="publishApprovedGrade"
                >
                  Publish latest approved grade to Canvas
                </UButton>
                <p class="text-xs text-muted">
                  Publishing is a separate, explicit action and updates the Canvas gradebook.
                </p>
                <p v-if="assessment.latestPublishJob?.last_error" class="text-xs text-error">
                  {{ assessment.latestPublishJob.last_error }}
                </p>
              </div>
              <div v-if="assessment.latestReview?.status === 'approved'" class="border-t border-default pt-3">
                <UButton
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-file-pen-line"
                  :disabled="correctionRevision"
                  @click="correctionRevision = true"
                >
                  Create correction revision
                </UButton>
                <p class="text-xs text-muted mt-2">
                  This starts a new review using the approved review as its basis. The existing approval and its Canvas publication record remain unchanged. A newly approved correction must be published separately.
                </p>
              </div>
            </div>

            <div
              v-if="(assessment.latestResult || (correctionRevision && assessment.latestApprovedReview?.grading_result_id)) && (assessment.latestReview?.status !== 'approved' || correctionRevision)"
              class="space-y-3 border-t border-default pt-4"
            >
              <div>
                <h4 class="text-sm font-semibold text-highlighted">{{ correctionRevision ? "Correction revision" : "Examiner decision" }}</h4>
                <p class="text-xs text-muted mt-1">
                  Review the AI suggestion, adjust it, and save a draft or approve the final score.
                </p>
              </div>

              <div v-if="criterionReviews.length" class="space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 class="text-sm font-semibold text-highlighted">Examiner criterion review</h5>
                    <p class="text-xs text-muted">
                      Edit each criterion score and feedback. The total is calculated automatically.
                    </p>
                  </div>
                  <UBadge color="info" variant="subtle">
                    Total: {{ criterionTotal }} / {{ criterionReviews.reduce((sum, item) => sum + Number(item.max_score || 0), 0) }}
                  </UBadge>
                </div>

                <div
                  v-for="(criterion, index) in criterionReviews"
                  :key="criterion.criterion_id || index"
                  class="rounded-lg border border-default p-3 space-y-3"
                >
                  <div class="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p class="text-sm font-semibold">{{ criterion.criterion_name || `Criterion ${index + 1}` }}</p>
                      <p class="text-xs text-muted">
                        AI suggestion: {{ criterion.ai_score ?? '—' }} / {{ criterion.max_score }}
                      </p>
                    </div>
                    <UBadge color="neutral" variant="subtle">{{ criterion.max_score }} points maximum</UBadge>
                  </div>

                  <UFormField label="Examiner score">
                    <UInput
                      v-model.number="criterion.score"
                      type="number"
                      min="0"
                      :max="Number(criterion.max_score)"
                      step="any"
                      class="w-full"
                    />
                  </UFormField>

                  <p v-if="criterion.evidence" class="text-xs text-muted">
                    <span class="font-medium">AI evidence:</span> {{ criterion.evidence }}
                  </p>

                  <p v-if="criterion.ai_feedback" class="text-xs text-muted">
                    <span class="font-medium">AI feedback:</span> {{ criterion.ai_feedback }}
                  </p>

                  <UFormField label="Examiner criterion feedback">
                    <UTextarea
                      v-model="criterion.feedback"
                      :rows="3"
                      class="w-full"
                      placeholder="Explain the Examiner's assessment for this criterion…"
                    />
                  </UFormField>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <UFormField :label="criterionReviews.length ? 'Calculated total score' : 'Approved score'">
                  <div v-if="criterionReviews.length" class="rounded-md border border-default px-3 py-2 font-semibold">
                    {{ criterionTotal }} / {{ assessment.assignment?.points_possible ?? '—' }}
                  </div>
                  <UInput
                    v-else
                    v-model.number="approvedScore"
                    type="number"
                    min="0"
                    :max="assessment.assignment?.points_possible ?? undefined"
                    class="w-full"
                  />
                </UFormField>

                <UFormField label="Grade (optional)">
                  <UInput v-model="approvedGrade" placeholder="e.g. A, Pass" class="w-full" />
                </UFormField>
              </div>

              <UFormField label="Examiner feedback">
                <UTextarea
                  v-model="examinerFeedback"
                  :rows="4"
                  class="w-full"
                  placeholder="Feedback for the student…"
                />
              </UFormField>

              <div class="flex flex-wrap gap-2">
                <UButton
                  color="neutral"
                  variant="outline"
                  :loading="savingReview"
                  @click="saveExaminerReview('draft')"
                >
                  Save draft
                </UButton>
                <UButton
                  :loading="savingReview"
                  @click="saveExaminerReview('approved')"
                >
                  Approve final grade
                </UButton>
              </div>

              <p class="text-xs text-muted">
                Approval does not publish the grade. Use the separate publish action after approval.
              </p>
            </div>
          </div>
        </UCard>
      </template>
    </template>
  </UDashboardPanel>
</template>
