<script setup lang="ts">
import {
  hasUsableCanvasFeedbackEvidence,
  isExpiredCanvasFeedbackAdminSession,
} from '~/utils/canvasFeedbackAttempt'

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
const adminTestMode = ref(false)
const adminTestSessionExpired = ref(false)
const adminTestStudentEmail = ref('')
const adminTestError = ref('')
const endingAdminTest = ref(false)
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

const previewingAttachmentKey = ref('')
const attachmentPreviewLoading = ref(false)
const attachmentPreviewError = ref('')
const attachmentPreviewText = ref('')
const attachmentPreviewUrl = ref('')
const attachmentPreviewKind = ref('')
const attachmentPreviewRequestId = ref(0)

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

function closeAttachmentPreview() {
  // Invalidate any request still in flight before clearing its preview.
  attachmentPreviewRequestId.value += 1

  if (attachmentPreviewUrl.value.startsWith('blob:')) {
    URL.revokeObjectURL(attachmentPreviewUrl.value)
  }

  previewingAttachmentKey.value = ''
  attachmentPreviewUrl.value = ''
  attachmentPreviewText.value = ''
  attachmentPreviewKind.value = ''
  attachmentPreviewError.value = ''
  attachmentPreviewLoading.value = false
}

async function previewCanvasAttachment(attemptId: string, index: number, key: string) {
  closeAttachmentPreview()
  const requestId = ++attachmentPreviewRequestId.value
  previewingAttachmentKey.value = key
  attachmentPreviewLoading.value = true
  attachmentPreviewError.value = ''

  try {
    const response = await fetch(
      `/api/canvas-feedback/attachments/${encodeURIComponent(attemptId)}/${index}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      },
    )

    if (requestId !== attachmentPreviewRequestId.value) return

    if (!response.ok) {
      let message = `Unable to retrieve the attachment (HTTP ${response.status}).`

      try {
        const errorBody = await response.json()
        message = errorBody?.statusMessage || errorBody?.message || message
      } catch {
        // Keep the HTTP fallback when the response is not JSON.
      }

      throw new Error(message)
    }

    const blob = await response.blob()
    if (requestId !== attachmentPreviewRequestId.value) return
    if (!blob.size) throw new Error('The attachment is empty.')

    const contentType = String(
      response.headers.get('content-type') || blob.type || '',
    ).toLowerCase()

    if (contentType.includes('application/pdf')) {
      attachmentPreviewUrl.value = URL.createObjectURL(
        new Blob([blob], { type: 'application/pdf' }),
      )
      attachmentPreviewKind.value = 'pdf'
      return
    }

    if (contentType.startsWith('text/')) {
      attachmentPreviewText.value = (await blob.text()).trim()
      attachmentPreviewKind.value = 'text'

      if (!attachmentPreviewText.value) {
        throw new Error('No readable text was found in this attachment.')
      }
      return
    }

    throw new Error('The server returned an unsupported attachment preview type.')
  } catch (error: any) {
    if (requestId === attachmentPreviewRequestId.value) {
      attachmentPreviewError.value =
        error?.message || 'Unable to preview this attachment.'
    }
  } finally {
    if (requestId === attachmentPreviewRequestId.value) {
      attachmentPreviewLoading.value = false
    }
  }
}

function markAdminTestSessionExpired() {
  adminTestSessionExpired.value = true
  adminTestError.value =
    'The 10-minute administrator test session has expired. Return to the test setup page and start a new session.'
  assignments.value = []
  historyLoaded.value = false
  closeAttachmentPreview()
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
      adminTestMode.value
        ? '/api/admin/canvas-feedback-test/history'
        : '/api/students/canvas-feedback/history',
      { query: { courseId: courseId.value } },
    )

    assignments.value = Array.isArray(result?.assignments)
      ? result.assignments
      : []
    historyLoaded.value = true
  } catch (error: any) {
    assignments.value = []
    if (adminTestMode.value && isExpiredCanvasFeedbackAdminSession(error)) {
      markAdminTestSessionExpired()
      historyError.value = ''
    } else {
      historyError.value =
        error?.data?.statusMessage ||
        error?.message ||
        'Unable to load your Canvas submission history.'
    }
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

async function exitAdminTestMode() {
  if (endingAdminTest.value) return

  endingAdminTest.value = true
  adminTestError.value = ''

  try {
    await $fetch('/api/admin/canvas-feedback-test/end', {
      method: 'POST',
    })

    closeAttachmentPreview()
    adminTestMode.value = false
    assignments.value = []
    historyLoaded.value = false
    await navigateTo('/admin/canvas-feedback-test')
  } catch (error: any) {
    adminTestError.value =
      error?.data?.statusMessage ||
      error?.message ||
      'Unable to end the administrator test session. Please try again.'
  } finally {
    endingAdminTest.value = false
  }
}

async function generateReflection(attempt: any) {
  if (
    !attempt?.id ||
    reflectingAttemptId.value ||
    adminTestSessionExpired.value ||
    !hasUsableCanvasFeedbackEvidence(attempt)
  ) return

  reflectingAttemptId.value = attempt.id
  reflectionErrorAttemptId.value = ''
  reflectionError.value = ''

  try {
    const result = await $fetch<any>(
      adminTestMode.value
        ? `/api/admin/canvas-feedback-test/${encodeURIComponent(attempt.id)}`
        : `/api/students/canvas-feedback/${encodeURIComponent(attempt.id)}`,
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
    if (adminTestMode.value && isExpiredCanvasFeedbackAdminSession(error)) {
      markAdminTestSessionExpired()
      reflectionErrorAttemptId.value = ''
      reflectionError.value = ''
    } else {
      reflectionErrorAttemptId.value = attempt.id
      reflectionError.value =
        error?.data?.statusMessage ||
        error?.message ||
        'Unable to generate reflective feedback. Please try again.'
    }
  } finally {
    reflectingAttemptId.value = ''
  }
}

onBeforeUnmount(() => {
  closeAttachmentPreview()
})

onMounted(async () => {
  loading.value = true
  pageError.value = ''

  try {
    // Check the separate administrator test session first. Ordinary
    // students cannot access this admin-only endpoint and continue below.
    try {
      const testStatus = await $fetch<any>(
        '/api/admin/canvas-feedback-test/status',
      )

      if (testStatus?.active === true && testStatus?.data) {
        adminTestMode.value = true
        adminTestStudentEmail.value = testStatus.data.studentEmail || ''
        canvasCourseId.value = String(testStatus.data.canvasCourseId || '')
        canvasConnected.value = true
        accessAllowed.value = true

        await loadHistory()
        return
      }
    } catch {
      // No active administrator test session; continue normal access checks.
    }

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

        <div
          v-if="adminTestMode"
          class="rounded-lg border border-warning/40 bg-warning/5 p-4 space-y-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="font-semibold text-highlighted">
                {{ adminTestSessionExpired ? 'Administrator Test Session Expired' : 'Administrator Test Mode' }}
              </p>
              <p v-if="!adminTestSessionExpired" class="mt-1 text-sm text-muted">
                Testing as {{ adminTestStudentEmail }} · Canvas Course {{ courseId }}
              </p>
              <p v-else class="mt-1 text-sm text-muted">
                The previous test session is no longer active. No further test requests will be sent.
              </p>
            </div>
            <UButton
              v-if="!adminTestSessionExpired"
              color="warning"
              variant="soft"
              icon="i-lucide-log-out"
              :loading="endingAdminTest"
              @click="exitAdminTestMode"
            >
              Exit test mode
            </UButton>
            <UButton
              v-else
              color="primary"
              variant="soft"
              icon="i-lucide-arrow-left"
              to="/admin/canvas-feedback-test"
            >
              Return to test setup
            </UButton>
          </div>
          <p class="text-sm text-muted">
            This is a temporary administrator test session. It does not create
            a student identity link or change a grade, and it uses a separate
            reflection cooldown.
          </p>
          <UAlert
            v-if="adminTestError"
            color="error"
            variant="subtle"
            :description="adminTestError"
          />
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

          <UCard v-if="!adminTestMode">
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

                      <div
                        v-if="file.url && safeHttpUrl(file.url)"
                        class="flex flex-wrap items-center gap-3"
                      >
                        <UButton
                          size="xs"
                          color="primary"
                          variant="soft"
                          icon="i-lucide-eye"
                          :loading="attachmentPreviewLoading && previewingAttachmentKey === `${attempt.id}-${index}`"
                          @click="previewCanvasAttachment(attempt.id, index, `${attempt.id}-${index}`)"
                        >
                          Preview
                        </UButton>
                        <a
                          :href="safeHttpUrl(file.url) || undefined"
                          :download="file.displayName || file.filename"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="text-sm text-primary underline"
                        >
                          Download
                        </a>
                      </div>
                      <span v-else class="text-xs text-muted">
                        {{
                          file.downloadStatus === 'temporarily_unavailable'
                            ? 'Temporarily unavailable'
                            : 'File archive unavailable'
                        }}
                      </span>

                      <div
                        v-if="previewingAttachmentKey === `${attempt.id}-${index}`"
                        class="w-full basis-full space-y-2 rounded-md border border-default p-3"
                      >
                        <div class="flex items-center justify-between gap-2">
                          <p class="text-sm font-semibold text-highlighted">
                            Read-only attachment preview
                          </p>
                          <UButton
                            size="xs"
                            color="neutral"
                            variant="ghost"
                            icon="i-lucide-x"
                            @click="closeAttachmentPreview"
                          >
                            Close
                          </UButton>
                        </div>

                        <div
                          v-if="attachmentPreviewLoading"
                          class="flex items-center gap-2 text-sm text-muted"
                        >
                          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
                          Preparing preview…
                        </div>

                        <UAlert
                          v-else-if="attachmentPreviewError"
                          color="warning"
                          variant="subtle"
                          :description="attachmentPreviewError"
                        />

                        <iframe
                          v-else-if="attachmentPreviewKind === 'pdf' && attachmentPreviewUrl"
                          :src="attachmentPreviewUrl"
                          title="Read-only PDF attachment preview"
                          class="h-[650px] w-full rounded-md border border-default"
                        />

                        <pre
                          v-else-if="attachmentPreviewKind === 'text'"
                          class="max-h-[650px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-elevated/50 p-3 text-sm"
                        >{{ attachmentPreviewText }}</pre>
                      </div>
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
                          {{ adminTestMode
                            ? 'Feedback uses submitted text, links, and downloadable attachments, including supported PDFs and images.'
                            : 'Feedback is based on the readable text in this submission.' }}
                        </p>
                        <p
                          v-if="!hasUsableCanvasFeedbackEvidence(attempt)"
                          class="text-xs text-muted"
                        >
                          No submission text, valid link, or downloadable attachment is available for this attempt.
                        </p>
                      </div>

                      <UButton
                        size="sm"
                        color="primary"
                        variant="soft"
                        icon="i-lucide-sparkles"
                        :loading="reflectingAttemptId === attempt.id"
                        :disabled="
                          !!reflectingAttemptId ||
                          adminTestSessionExpired ||
                          !hasUsableCanvasFeedbackEvidence(attempt)
                        "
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
