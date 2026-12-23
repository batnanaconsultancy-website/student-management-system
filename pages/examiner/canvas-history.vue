<script setup lang="ts">
definePageMeta({
  layout: 'examiner',
  middleware: ['examiner'],
})

const page = ref(1)
const reviews = ref<any[]>([])
const loading = ref(true)
const errorMessage = ref('')
const hasMore = ref(false)

async function fetchHistory() {
  loading.value = true
  errorMessage.value = ''
  try {
    const response: any = await $fetch('/api/examiner/canvas-assessments/history', {
      query: { page: page.value },
    })
    reviews.value = response?.data?.reviews || []
    hasMore.value = Boolean(response?.data?.hasMore)
  } catch (error: any) {
    errorMessage.value = error?.data?.statusMessage || error?.message || 'Unable to load grading history.'
  } finally {
    loading.value = false
  }
}

function formatDate(value: string | null | undefined) {
  if (!value) return 'Not recorded'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleString()
}

function publicationColor(status: string) {
  if (status === 'published') return 'success'
  if (status === 'failed' || status === 'reconciliation_required') return 'error'
  if (status === 'queued' || status === 'processing') return 'warning'
  return 'neutral'
}

function reviewColor(status: string) {
  if (status === 'approved') return 'success'
  if (status === 'rejected') return 'error'
  return 'warning'
}

function displayValue(value: any) {
  if (value == null || value === '') return '—'
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  return String(value)
}

async function changePage(nextPage: number) {
  if (nextPage < 1 || loading.value) return
  page.value = nextPage
  await fetchHistory()
}

onMounted(fetchHistory)
</script>

<template>
  <UDashboardPanel id="examiner-canvas-history" :ui="{ body: 'overflow-auto' }">
    <template #header>
      <UDashboardNavbar title="Past Canvas Assignments Graded">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton size="sm" variant="outline" icon="i-lucide-arrow-left" to="/examiner/dashboard">
            My assessments
          </UButton>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="space-y-4">
        <div>
          <h2 class="text-base font-semibold text-highlighted">Grading history</h2>
          <p class="text-sm text-muted mt-1">
            Read-only records of your Canvas assessment reviews, including earlier revisions and publication outcomes.
            This history remains available when an assessment allocation is removed.
          </p>
        </div>

        <UAlert
          v-if="errorMessage"
          color="error"
          variant="subtle"
          title="History could not be loaded"
          :description="errorMessage"
        />

        <div v-if="loading" class="space-y-3">
          <USkeleton v-for="item in 3" :key="item" class="h-48 w-full" />
        </div>

        <div v-else-if="!reviews.length" class="rounded-lg border border-default p-6 text-center">
          <UIcon name="i-lucide-history" class="size-9 mx-auto mb-2 text-muted" />
          <p class="font-medium text-highlighted">No past Canvas reviews found</p>
          <p class="text-sm text-muted mt-1">Approved, rejected and draft review records will appear here.</p>
        </div>

        <div v-else class="space-y-4">
          <UCard v-for="review in reviews" :key="review.id" :ui="{ body: 'space-y-4' }">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="font-semibold text-highlighted">{{ review.student?.name || 'Canvas student' }}</p>
                <p class="text-sm">{{ review.assignment?.name || 'Canvas assessment' }}</p>
                <p class="text-xs text-muted">
                  {{ review.course?.name || 'Course unavailable' }}
                  <span v-if="review.course?.course_code"> · {{ review.course.course_code }}</span>
                  · {{ review.scope === 'canvas_bachelor' ? 'Bachelor' : review.scope === 'canvas_masters' ? 'Masters' : 'Scope unavailable' }}
                </p>
              </div>
              <div class="flex flex-wrap gap-2">
                <UBadge :color="reviewColor(review.status)" variant="subtle">{{ review.status }}</UBadge>
                <UBadge color="neutral" variant="subtle">Attempt {{ review.attempt?.attempt ?? '—' }}</UBadge>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="rounded-lg border border-default p-3">
                <p class="text-xs text-muted">Original AI suggestion</p>
                <p class="text-lg font-semibold text-highlighted">
                  {{ review.aiResult?.suggested_score ?? '—' }}
                  <span v-if="review.assignment?.points_possible != null" class="text-xs font-normal text-muted">/ {{ review.assignment.points_possible }}</span>
                </p>
                <p class="text-sm text-muted">{{ review.aiResult?.suggested_grade || 'No suggested grade' }}</p>
              </div>
              <div class="rounded-lg border border-default p-3">
                <p class="text-xs text-muted">Examiner reviewed grade</p>
                <p class="text-lg font-semibold text-highlighted">
                  {{ review.approved_score ?? review.review_score ?? '—' }}
                  <span v-if="review.assignment?.points_possible != null" class="text-xs font-normal text-muted">/ {{ review.assignment.points_possible }}</span>
                </p>
                <p class="text-sm text-muted">{{ review.approved_grade || review.review_grade || 'No final grade recorded' }}</p>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <p class="text-xs font-medium text-muted mb-1">Review recorded</p>
                <p>{{ formatDate(review.created_at) }}</p>
              </div>
              <div>
                <p class="text-xs font-medium text-muted mb-1">Approved</p>
                <p>{{ formatDate(review.approved_at) }}</p>
              </div>
            </div>

            <div v-if="review.aiResult" class="space-y-2">
              <p class="text-sm font-semibold text-highlighted">Original AI feedback</p>
              <p v-if="review.aiResult.overall_feedback" class="text-sm whitespace-pre-wrap">{{ review.aiResult.overall_feedback }}</p>
              <p v-if="review.aiResult.rationale" class="text-sm text-muted whitespace-pre-wrap">{{ review.aiResult.rationale }}</p>
              <details v-if="review.aiResult.criterion_feedback">
                <summary class="cursor-pointer text-sm text-primary">View original AI criterion feedback</summary>
                <pre class="mt-2 rounded-md bg-muted/30 p-3 text-xs whitespace-pre-wrap break-words">{{ displayValue(review.aiResult.criterion_feedback) }}</pre>
              </details>
            </div>

            <div v-if="review.examiner_feedback || review.examiner_criteria || review.criterion_reviews" class="space-y-2">
              <p class="text-sm font-semibold text-highlighted">Examiner feedback and criteria</p>
              <p v-if="review.examiner_feedback" class="text-sm whitespace-pre-wrap">{{ review.examiner_feedback }}</p>
              <details v-if="review.examiner_criteria">
                <summary class="cursor-pointer text-sm text-primary">View Examiner criteria</summary>
                <pre class="mt-2 rounded-md bg-muted/30 p-3 text-xs whitespace-pre-wrap break-words">{{ displayValue(review.examiner_criteria) }}</pre>
              </details>
              <details v-if="review.criterion_reviews">
                <summary class="cursor-pointer text-sm text-primary">View criterion review decisions</summary>
                <pre class="mt-2 rounded-md bg-muted/30 p-3 text-xs whitespace-pre-wrap break-words">{{ displayValue(review.criterion_reviews) }}</pre>
              </details>
            </div>

            <div class="border-t border-default pt-3 space-y-2">
              <p class="text-sm font-semibold text-highlighted">Canvas publication history</p>
              <div v-if="review.publicationJobs?.length" class="space-y-2">
                <div v-for="job in review.publicationJobs" :key="job.id" class="rounded-md border border-default p-3">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <UBadge :color="publicationColor(job.status)" variant="subtle">{{ job.status }}</UBadge>
                    <span class="text-xs text-muted">{{ formatDate(job.published_at || job.updated_at || job.created_at) }}</span>
                  </div>
                  <p class="text-xs text-muted mt-1">Publication attempts: {{ job.attempts ?? 0 }}</p>
                  <p v-if="job.last_error" class="text-xs text-error mt-1">{{ job.last_error }}</p>
                </div>
              </div>
              <p v-else class="text-sm text-muted">No Canvas publication record is linked to this review.</p>
            </div>
          </UCard>
        </div>

        <div v-if="!loading && reviews.length" class="flex items-center justify-between gap-3">
          <UButton size="sm" variant="outline" :disabled="page <= 1 || loading" @click="changePage(page - 1)">
            Previous
          </UButton>
          <span class="text-xs text-muted">Page {{ page }}</span>
          <UButton size="sm" variant="outline" :disabled="!hasMore || loading" @click="changePage(page + 1)">
            Next
          </UButton>
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
