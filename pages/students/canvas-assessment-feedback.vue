<script setup lang="ts">
definePageMeta({
  layout: 'custom',
  middleware: ['auth', 'student-only'],
})

const loading = ref(true)
const connecting = ref(false)
const loadingHistory = ref(false)
const canvasConnected = ref(false)
const verifiedCanvasEmail = ref('')
const accessAllowed = ref(false)
const previewMode = ref(false)
const studentView = ref(false)
const pageError = ref('')
const connectionError = ref('')
const connectionSuccess = ref('')
const historyError = ref('')
const canvasStudentId = ref('')
const canvasCourseId = ref('')
const assignments = ref<any[]>([])
const historyLoaded = ref(false)
const reflectingAttemptId = ref('')
const reflectionErrorAttemptId = ref('')
const reflectionError = ref('')
const reflectionFeedbackByAttempt = ref<Record<string, any>>({})

const courseId = computed(() => canvasCourseId.value.trim())
const canConnect = computed(() =>
  /^\d+$/.test(canvasStudentId.value.trim()) &&
  /^\d+$/.test(courseId.value) &&
  !connecting.value
)

function formatDate(value: string | null) {
  if (!value) return 'Not available'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Not available'
  return date.toLocaleString()
}

function safeHttpUrl(value: string | null) {
  if (!value || typeof value !== 'string') return null
  try {
    const parsed = new URL(value)
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : null
  } catch {
    return null
  }
}

function formatFileSize(size: number | null) {
  if (!size || !Number.isFinite(size)) return ''
  if (size < 1024) return `${size} bytes`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

async function loadHistory() {
  if (!/^\d+$/.test(courseId.value)) {
    historyError.value = 'Enter a valid numeric Canvas Course ID.'
    return
  }

  loadingHistory.value = true
  historyError.value = ''
  historyLoaded.value = false

  try {
    const result = await $fetch<any>(
      '/api/students/canvas-feedback/history',
      { query: { courseId: courseId.value } },
    )

    assignments.value = Array.isArray(result?.assignments)
      ? result.assignments
      : []
    historyLoaded.value = true
  } catch (error: any) {
    assignments.value = []
    historyError.value =
      error?.data?.statusMessage ||
      error?.message ||
      'Unable to load your Canvas submission history.'
  } finally {
    loadingHistory.value = false
  }
}

async function connectCanvas() {
  if (!canConnect.value) return

  connecting.value = true
  connectionError.value = ''
  connectionSuccess.value = ''
  historyError.value = ''

  try {
    const result = await $fetch<any>(
      '/api/students/canvas-feedback/connect',
      {
        method: 'POST',
        body: {
          canvasStudentId: canvasStudentId.value.trim(),
          canvasCourseId: courseId.value,
        },
      },
    )

    if (!result?.connected) {
      throw new Error('Canvas account connection could not be confirmed.')
    }

    connectionSuccess.value = result.alreadyConnected
      ? 'Your Canvas account is already connected.'
      : 'Your Canvas account has been verified and connected.'

    canvasConnected.value = true
    verifiedCanvasEmail.value = ''
    canvasStudentId.value = ''
    await loadHistory()
  } catch (error: any) {
    connectionError.value =
      error?.data?.statusMessage ||
      error?.message ||
      'Unable to connect your Canvas account.'
  } finally {
    connecting.value = false
  }
}

async function generateReflection(attempt: any) {
  if (!attempt?.id || reflectingAttemptId.value) return

  reflectingAttemptId.value = attempt.id
  reflectionErrorAttemptId.value = ''
  reflectionError.value = ''

  try {
    const result = await $fetch<any>(
      `/api/students/canvas-feedback/${encodeURIComponent(attempt.id)}`,
      { method: 'POST' },
    )

    if (!result?.success || !result?.feedback) {
      throw new Error('The feedback response was incomplete.')
    }

    reflectionFeedbackByAttempt.value = {
      ...reflectionFeedbackByAttempt.value,
      [attempt.id]: result.feedback,
    }
  } catch (error: any) {
    reflectionErrorAttemptId.value = attempt.id
    reflectionError.value =
      error?.data?.statusMessage ||
      error?.message ||
      'Unable to generate reflective feedback. Please try again.'
  } finally {
    reflectingAttemptId.value = ''
  }
}

onMounted(async () => {
  loading.value = true
  pageError.value = ''

  try {
    // This endpoint checks only the selected student's activation status.
    // A validated Admin Student View session receives preview metadata only.
    const access = await $fetch<{
      eligible?: boolean
      studentView?: boolean
    }>('/api/students/canvas-feedback/access')

    if (access?.eligible !== true) {
      pageError.value = 'Your Final Project assessment has not been activated.'
      return
    }

    if (access.studentView === true) {
      studentView.value = true
      previewMode.value = true
      return
    }

    accessAllowed.value = true

    // Only a real student session may check the saved Canvas connection.
    try {
      const connection = await $fetch<any>(
        '/api/students/canvas-feedback/status',
      )

      canvasConnected.value = connection?.connected === true
      verifiedCanvasEmail.value = connection?.verifiedEmail || ''

      if (connection?.reason === 'identity_mismatch') {
        connectionError.value =
          'Your Canvas primary email no longer matches your verified SIS identity. Contact an administrator.'
      }
    } catch (connectionStatusError: any) {
      connectionError.value =
        connectionStatusError?.data?.statusMessage ||
        'Unable to check your saved Canvas connection. You can verify it again below.'
    }
  } catch (error: any) {
    pageError.value =
      error?.data?.statusMessage ||
      error?.message ||
      'Unable to verify access to Canvas Assessment Feedback.'
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <UDashboardPanel id="student-canvas-assessment-feedback" :ui="{ body: 'overflow-auto' }">
    <template #header>
      <UDashboardNavbar title="Canvas Assessment Feedback">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-4xl space-y-6 pb-10">
        <div>
          <h1 class="text-xl font-semibold text-highlighted">
            Canvas Assessment Feedback
          </h1>
          <p class="mt-1 text-sm text-muted">
            Review your assessment instructions and previous Canvas submissions.
            Use the feedback process to reflect on your work and improve it.
          </p>
        </div>

        <UCard v-if="loading">
          <div class="flex items-center gap-3 text-sm text-muted">
            <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
            Verifying your access…
          </div>
        </UCard>

        <UCard v-else-if="previewMode">
          <div class="space-y-4">
            <UAlert
              color="warning"
              variant="subtle"
              title="Administrator Preview — Read Only"
              description="You are previewing the Canvas Assessment Feedback page as an administrator. This preview confirms that the selected student is eligible for the feature, but it does not connect to Canvas or display private submission history."
              icon="i-lucide-eye"
            />
            <div class="flex items-start gap-3">
              <UIcon name="i-lucide-lock" class="size-6 text-warning shrink-0" />
              <div>
                <p class="font-medium text-highlighted">
                  Student actions are disabled in this preview
                </p>
                <p class="mt-1 text-sm text-muted">
                  Canvas account connection, submission history, attachment access,
                  and reflective feedback are available only when the student signs
                  in using their own account.
                </p>
              </div>
            </div>
          </div>
        </UCard>

        <UCard v-else-if="!accessAllowed">
          <div class="flex items-start gap-3">
            <UIcon name="i-lucide-lock" class="size-6 text-warning shrink-0" />
            <div>
              <p class="font-medium text-highlighted">
                Canvas Assessment Feedback is unavailable
              </p>
              <p class="mt-1 text-sm text-muted">
                {{ pageError }}
              </p>
            </div>
          </div>
        </UCard>

        <template v-else>
          <UAlert
            color="info"
            variant="subtle"
            title="Your submissions remain in Canvas"
            description="Use Canvas to submit new work or resubmit improved work. This SIS page provides a view of your synchronized submission history; it does not submit work or change Canvas deadlines."
            icon="i-lucide-info"
          />

          <UAlert
            color="success"
            variant="subtle"
            title="Reflective learning feedback"
            description="You can request AI feedback on an individual submission attempt. It highlights strengths, areas to reconsider, and questions to guide your own improvements. It does not award marks, provide model answers, or replace feedback from your Examiner."
            icon="i-lucide-message-square-text"
          />

          <UCard>
            <template #header>
              <div>
                <h2 class="font-semibold text-highlighted">
                  {{ canvasConnected ? 'Canvas account connected' : 'Connect your Canvas account' }}
                </h2>
                <p class="mt-1 text-sm text-muted">
                  {{
                    canvasConnected
                      ? 'Your verified Canvas identity is saved securely. You do not need to enter your Canvas Student ID again.'
                      : 'Enter your Canvas Student ID once. Your Canvas primary email must match your SIS email.'
                  }}
                </p>
              </div>
            </template>

            <div class="space-y-4">
              <UAlert
                v-if="canvasConnected"
                color="success"
                variant="subtle"
                title="Verified Canvas identity"
                :description="verifiedCanvasEmail || 'Your Canvas account is securely linked to your SIS account.'"
                icon="i-lucide-shield-check"
              />

              <form class="space-y-4" @submit.prevent="connectCanvas">
                <div v-if="!canvasConnected" class="space-y-1.5">
                  <label class="text-sm font-medium" for="canvas-student-id">
                    Canvas Student ID
                  </label>
                  <UInput
                    id="canvas-student-id"
                    v-model="canvasStudentId"
                    type="text"
                    inputmode="numeric"
                    autocomplete="off"
                    placeholder="Enter your numeric Canvas Student ID"
                    class="w-full"
                  />
                </div>

                <div class="space-y-1.5">
                  <label class="text-sm font-medium" for="canvas-course-id">
                    Canvas Course ID
                  </label>
                  <UInput
                    id="canvas-course-id"
                    v-model="canvasCourseId"
                    type="text"
                    inputmode="numeric"
                    autocomplete="off"
                    placeholder="Enter the numeric Canvas Course ID"
                    class="w-full"
                  />
                </div>

                <UAlert
                  v-if="connectionError"
                  color="error"
                  variant="subtle"
                  :description="connectionError"
                />

                <UAlert
                  v-if="connectionSuccess"
                  color="success"
                  variant="subtle"
                  :description="connectionSuccess"
                />

                <div class="flex flex-wrap gap-2">
                  <UButton
                    v-if="!canvasConnected"
                    type="submit"
                    :loading="connecting"
                    :disabled="!canConnect"
                    icon="i-lucide-link"
                  >
                    Verify and connect Canvas
                  </UButton>

                  <UButton
                    type="button"
                    color="primary"
                    variant="soft"
                    :loading="loadingHistory"
                    :disabled="!/^\\d+$/.test(courseId) || connecting"
                    icon="i-lucide-refresh-cw"
                    @click="loadHistory"
                  >
                    Load submission history
                  </UButton>
                </div>
              </form>
            </div>
          </UCard>

          <UAlert
            v-if="historyError"
            color="error"
            variant="subtle"
            :description="historyError"
          />

          <div v-if="loadingHistory" class="flex items-center gap-3 text-sm text-muted">
            <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
            Loading your synchronized Canvas history…
          </div>

          <template v-if="historyLoaded && !loadingHistory">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 class="text-lg font-semibold text-highlighted">
                  Assessment assignments
                </h2>
                <p class="text-sm text-muted">
                  Course ID: {{ courseId }}
                </p>
              </div>
              <UBadge color="success" variant="subtle">
                Verified Canvas access
              </UBadge>
            </div>

            <UCard v-if="assignments.length === 0">
              <div class="py-5 text-center">
                <UIcon name="i-lucide-inbox" class="mx-auto mb-2 size-8 text-muted" />
                <p class="font-medium text-highlighted">
                  No selected assessment assignments found
                </p>
                <p class="mt-1 text-sm text-muted">
                  No assessment assignments are currently configured for this course.
                  Contact the program administrator if you believe this is incorrect.
                </p>
              </div>
            </UCard>

            <UCard
              v-for="assignment in assignments"
              :key="assignment.canvasAssignmentId"
              class="space-y-4"
            >
              <template #header>
                <div class="space-y-1">
                  <h3 class="font-semibold text-highlighted">
                    {{ assignment.name || `Assignment ${assignment.canvasAssignmentId}` }}
                  </h3>
                  <p class="text-xs text-muted">
                    Canvas Assignment ID: {{ assignment.canvasAssignmentId }}
                  </p>
                </div>
              </template>

              <div class="space-y-3">
                <div v-if="assignment.description">
                  <h4 class="mb-1 text-sm font-medium text-highlighted">
                    Assignment instructions
                  </h4>
                  <p class="whitespace-pre-wrap text-sm text-default">
                    {{ assignment.description }}
                  </p>
                </div>

                <div class="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
                  <span>
                    Due: {{ formatDate(assignment.dueAt) }}
                  </span>
                  <span>
                    Assignment data synced: {{ formatDate(assignment.assignmentSyncedAt) }}
                  </span>
                </div>

                <UDivider />

                <div class="flex items-center justify-between gap-2">
                  <h4 class="font-medium text-highlighted">
                    Submission history
                  </h4>
                  <UBadge variant="subtle" color="neutral">
                    {{ assignment.attempts?.length || 0 }} attempt(s)
                  </UBadge>
                </div>

                <div
                  v-if="!assignment.attempts?.length"
                  class="rounded-lg border border-dashed border-default p-4 text-sm text-muted"
                >
                  No synchronized submission attempts were found for this assignment.
                </div>

                <div
                  v-for="attempt in assignment.attempts"
                  :key="attempt.id"
                  class="rounded-lg border border-default p-4 space-y-3"
                >
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-highlighted">
                        Attempt {{ attempt.attempt }}
                      </span>
                      <UBadge
                        v-if="attempt.isLatest"
                        color="success"
                        variant="subtle"
                      >
                        Latest captured attempt
                      </UBadge>
                    </div>
                    <span class="text-xs text-muted">
                      {{ formatDate(attempt.submittedAt) }}
                    </span>
                  </div>

                  <div v-if="attempt.body" class="space-y-1">
                    <p class="text-xs font-medium text-muted">
                      Submitted text
                    </p>
                    <p class="whitespace-pre-wrap break-words text-sm">
                      {{ attempt.body }}
                    </p>
                  </div>

                  <div v-if="safeHttpUrl(attempt.url)" class="text-sm">
                    <a
                      :href="safeHttpUrl(attempt.url) || undefined"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="text-primary underline"
                    >
                      Open submitted URL
                    </a>
                  </div>

                  <div v-if="attempt.attachments?.length" class="space-y-2">
                    <p class="text-xs font-medium text-muted">
                      Submitted attachments
                    </p>

                    <div
                      v-for="(file, index) in attempt.attachments"
                      :key="`${attempt.id}-${index}`"
                      class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-elevated/50 p-3"
                    >
                      <div class="min-w-0">
                        <p class="break-all text-sm font-medium">
                          {{ file.displayName || file.filename }}
                        </p>
                        <p class="text-xs text-muted">
                          {{ file.contentType || 'File' }}
                          <span v-if="file.size">
                            · {{ formatFileSize(file.size) }}
                          </span>
                        </p>
                      </div>

                      <a
                        v-if="file.url && safeHttpUrl(file.url)"
                        :href="safeHttpUrl(file.url) || undefined"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="shrink-0 text-sm text-primary underline"
                      >
                        Open attachment
                      </a>
                      <span v-else class="text-xs text-muted">
                        {{
                          file.downloadStatus === 'temporarily_unavailable'
                            ? 'Temporarily unavailable'
                            : 'File archive unavailable'
                        }}
                      </span>
                    </div>
                  </div>

                  <p class="text-xs text-muted">
                    Submission record captured: {{ formatDate(attempt.capturedAt) }}
                  </p>

                  <UDivider />

                  <div class="space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h5 class="text-sm font-semibold text-highlighted">
                          Reflect on this attempt
                        </h5>
                        <p class="text-xs text-muted">
                          Feedback is based on the readable text in this submission.
                        </p>
                      </div>

                      <UButton
                        size="sm"
                        color="primary"
                        variant="soft"
                        icon="i-lucide-sparkles"
                        :loading="reflectingAttemptId === attempt.id"
                        :disabled="!!reflectingAttemptId"
                        @click="generateReflection(attempt)"
                      >
                        {{
                          reflectionFeedbackByAttempt[attempt.id]
                            ? 'Regenerate feedback'
                            : 'Generate reflective feedback'
                        }}
                      </UButton>
                    </div>

                    <UAlert
                      v-if="reflectionErrorAttemptId === attempt.id && reflectionError"
                      color="error"
                      variant="subtle"
                      :description="reflectionError"
                    />

                    <div
                      v-if="reflectionFeedbackByAttempt[attempt.id]"
                      class="space-y-4 rounded-lg border border-default p-4"
                    >
                      <div>
                        <h6 class="text-sm font-semibold text-highlighted">
                          Overall reflection
                        </h6>
                        <p class="mt-1 whitespace-pre-wrap text-sm text-default">
                          {{ reflectionFeedbackByAttempt[attempt.id].overallSummary }}
                        </p>
                      </div>

                      <div v-if="reflectionFeedbackByAttempt[attempt.id].strengths?.length">
                        <h6 class="text-sm font-semibold text-highlighted">
                          Strengths identified
                        </h6>
                        <ul class="mt-2 list-disc space-y-2 pl-5">
                          <li
                            v-for="(item, index) in reflectionFeedbackByAttempt[attempt.id].strengths"
                            :key="`strength-${attempt.id}-${index}`"
                            class="text-sm"
                          >
                            <p class="font-medium">{{ item.point }}</p>
                            <p class="mt-1 text-muted">{{ item.evidence }}</p>
                          </li>
                        </ul>
                      </div>

                      <div v-if="reflectionFeedbackByAttempt[attempt.id].improvementAreas?.length">
                        <h6 class="text-sm font-semibold text-highlighted">
                          Areas to reconsider
                        </h6>
                        <div class="mt-2 space-y-3">
                          <div
                            v-for="(item, index) in reflectionFeedbackByAttempt[attempt.id].improvementAreas"
                            :key="`improvement-${attempt.id}-${index}`"
                            class="rounded-md bg-elevated/50 p-3"
                          >
                            <p class="text-sm font-medium">{{ item.area }}</p>
                            <p class="mt-1 text-sm text-muted">
                              Evidence: {{ item.evidence }}
                            </p>
                            <p class="mt-1 text-sm text-muted">
                              Why it matters: {{ item.whyItMatters }}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div v-if="reflectionFeedbackByAttempt[attempt.id].reflectiveQuestions?.length">
                        <h6 class="text-sm font-semibold text-highlighted">
                          Questions to think about
                        </h6>
                        <ol class="mt-2 list-decimal space-y-2 pl-5">
                          <li
                            v-for="(question, index) in reflectionFeedbackByAttempt[attempt.id].reflectiveQuestions"
                            :key="`question-${attempt.id}-${index}`"
                            class="text-sm"
                          >
                            {{ question }}
                          </li>
                        </ol>
                      </div>

                      <div v-if="reflectionFeedbackByAttempt[attempt.id].nextSteps?.length">
                        <h6 class="text-sm font-semibold text-highlighted">
                          Suggested next steps
                        </h6>
                        <ul class="mt-2 list-disc space-y-2 pl-5">
                          <li
                            v-for="(step, index) in reflectionFeedbackByAttempt[attempt.id].nextSteps"
                            :key="`step-${attempt.id}-${index}`"
                            class="text-sm"
                          >
                            {{ step }}
                          </li>
                        </ul>
                      </div>

                      <div v-if="reflectionFeedbackByAttempt[attempt.id].evidenceLimitations?.length">
                        <h6 class="text-sm font-semibold text-highlighted">
                          Evidence limitations
                        </h6>
                        <ul class="mt-2 list-disc space-y-1 pl-5">
                          <li
                            v-for="(limitation, index) in reflectionFeedbackByAttempt[attempt.id].evidenceLimitations"
                            :key="`limitation-${attempt.id}-${index}`"
                            class="text-sm text-muted"
                          >
                            {{ limitation }}
                          </li>
                        </ul>
                      </div>

                      <p class="text-xs text-muted">
                        This is formative learning support, not a grade or an Examiner decision.
                      </p>
                    </div>
                  </div>
                </div>

                <p v-if="assignment.latestAttemptCapturedAt" class="text-xs text-muted">
                  Latest attempt capture:
                  {{ formatDate(assignment.latestAttemptCapturedAt) }}
                </p>
              </div>
            </UCard>

            <UAlert
              color="warning"
              variant="subtle"
              title="History synchronization"
              description="The attempts shown here are records captured by the latest SIS Canvas synchronization. A recent submission may not appear until Canvas data is synchronized. Always use Canvas to confirm that a submission or resubmission was received."
              icon="i-lucide-clock"
            />
          </template>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
