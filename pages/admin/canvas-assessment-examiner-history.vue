<script setup lang="ts">
definePageMeta({
  layout: 'default',
  middleware: ['admin'],
})

const { showError } = useNotifications()

const loading = ref(false)
const report = ref<any>(null)
const scopeFilter = ref('all')
const examinerSearch = ref('')
const activeTab = ref('allocations')

const scopeItems = [
  { label: 'All scopes', value: 'all' },
  { label: 'Canvas Bachelor', value: 'canvas_bachelor' },
  { label: 'Canvas Masters', value: 'canvas_masters' },
]

const tabItems = [
  { label: 'Current allocations', value: 'allocations' },
  { label: 'Allocation history', value: 'history' },
  { label: 'Live progress', value: 'progress' },
  { label: 'Completion declarations', value: 'declarations' },
]

async function fetchReport() {
  loading.value = true
  try {
    const response: any = await $fetch('/api/admin/canvas/assessment-examiner-history')
    report.value = response?.data || null
  } catch (error: any) {
    showError(
      'Could not load Examiner history',
      error?.data?.statusMessage || error?.message || 'Please try again.',
    )
  } finally {
    loading.value = false
  }
}

function matches(row: any) {
  if (scopeFilter.value !== 'all' && row.scope !== scopeFilter.value) return false

  const query = examinerSearch.value.trim().toLowerCase()
  if (!query) return true

  return [
    row.examinerName,
    row.examinerEmail,
    row.facultyName,
    row.actor_email,
    row.submitted_by,
    row.courseName,
    row.assignmentName,
  ].some(value => String(value || '').toLowerCase().includes(query))
}

const examiners = computed(() =>
  (report.value?.examiners || []).filter(matches),
)

const currentCourses = computed(() =>
  (report.value?.currentCourses || []).filter(matches),
)

const currentAssignments = computed(() =>
  (report.value?.currentAssignments || []).filter(matches),
)

const auditEvents = computed(() =>
  (report.value?.audit || []).filter(matches),
)

const progressRows = computed(() =>
  (report.value?.currentProgress || []).filter(matches),
)

const declarations = computed(() =>
  (report.value?.declarations || []).filter(matches),
)

function scopeLabel(scope: string) {
  return scope === 'canvas_masters' ? 'Masters' : 'Bachelor'
}

function actionLabel(action: string) {
  const labels: Record<string, string> = {
    examiner_created: 'Examiner created',
    examiner_reused: 'Examiner reused',
    scope_added: 'Scope access granted',
    scope_removed: 'Scope access removed',
    course_added: 'Course access granted',
    course_removed: 'Course access removed',
    assignment_added: 'Assessment access granted',
    assignment_removed: 'Assessment access removed',
  }
  return labels[action] || action
}

function formatDate(value: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
}

function grantMetadata(event: any) {
  const action = event.action
  const oldValue = event.old_value || {}
  const newValue = event.new_value || {}

  if (action === 'assignment_removed' && oldValue.assigned_at) {
    return {
      by: oldValue.assigned_by || 'Not recorded',
      at: oldValue.assigned_at,
      exact: true,
    }
  }

  if (action === 'assignment_added' && newValue.assigned_at) {
    return {
      by: newValue.assigned_by || 'Not recorded',
      at: newValue.assigned_at,
      exact: true,
    }
  }

  if (action === 'assignment_added') {
    return {
      by: event.actor_email || 'Not recorded',
      at: event.created_at,
      exact: false,
    }
  }

  return null
}

function eventDetail(event: any) {
  const metadata = grantMetadata(event)
  if (metadata) {
    return metadata.exact
      ? `Original grant: ${metadata.by} · ${formatDate(metadata.at)}`
      : `Grant event recorded by ${metadata.by} · ${formatDate(metadata.at)} (original grant metadata unavailable)`
  }

  if (event.action === 'assignment_removed') {
    return 'Original grant metadata unavailable in this audit event.'
  }

  if (event.action === 'course_removed') {
    return 'Course removal recorded; original course grant date and grantor were not preserved.'
  }

  if (event.action === 'scope_removed') {
    return 'Scope removal recorded; original scope grant date and grantor were not preserved.'
  }

  return ''
}

function eventStatus(action: string) {
  return action.endsWith('_removed') ? 'Removed' : 'Granted / recorded'
}

function progressPercent(row: any) {
  if (!row.eligibleCount) return 0
  return Math.round((row.gradedCount / row.eligibleCount) * 100)
}

onMounted(fetchReport)
</script>

<template>
  <UDashboardPanel
    id="canvas-assessment-examiner-history"
    :ui="{
      root: 'relative flex flex-col min-w-0 h-full min-h-0 flex-1 overflow-hidden',
      body: 'flex flex-col min-w-0 min-h-0 flex-1 overflow-x-hidden overflow-y-auto',
    }"
  >
    <template #header>
      <UDashboardNavbar title="Examiner History & Progress">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-refresh-cw"
            :loading="loading"
            @click="fetchReport"
          >
            Refresh report
          </UButton>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-lg font-semibold">Canvas Examiner reporting</h2>
            <p class="text-sm text-muted">
              Current access, historical allocation events, grading progress and completion declarations.
            </p>
          </div>
          <UButton
            to="/admin/canvas-assessment-setup"
            color="neutral"
            variant="outline"
            icon="i-lucide-settings"
          >
            Assessment setup
          </UButton>
        </div>

        <UAlert
          color="info"
          variant="subtle"
          title="How to read this report"
          description="Current allocations show access held now. Allocation history shows recorded audit events. Live progress is recalculated from current access and latest captured submissions. Completion declarations are permanent point-in-time snapshots."
        />

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <UFormField label="Assessment scope">
            <USelect
              v-model="scopeFilter"
              :items="scopeItems"
              value-key="value"
              class="w-full"
            />
          </UFormField>
          <UFormField label="Search Examiner, course or assignment">
            <UInput
              v-model="examinerSearch"
              icon="i-lucide-search"
              placeholder="Name, email, course or assignment"
              class="w-full"
            />
          </UFormField>
        </div>

        <div v-if="loading && !report" class="flex justify-center py-12">
          <UIcon name="i-lucide-loader-circle" class="size-7 animate-spin text-muted" />
        </div>

        <template v-else-if="report">
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <UCard>
              <p class="text-xs text-muted">Examiners</p>
              <p class="text-2xl font-semibold">{{ examiners.length }}</p>
              <p class="text-xs text-muted">Matching the current filters</p>
            </UCard>
            <UCard>
              <p class="text-xs text-muted">Current course allocations</p>
              <p class="text-2xl font-semibold">{{ currentCourses.length }}</p>
              <p class="text-xs text-muted">Active course access records</p>
            </UCard>
            <UCard>
              <p class="text-xs text-muted">Current assessment allocations</p>
              <p class="text-2xl font-semibold">{{ currentAssignments.length }}</p>
              <p class="text-xs text-muted">Individual assessment access records</p>
            </UCard>
          </div>

          <UTabs v-model="activeTab" :items="tabItems" class="w-full" />

          <section v-if="activeTab === 'allocations'" class="space-y-4">
            <UCard>
              <template #header>
                <div>
                  <h3 class="font-semibold">Examiner accounts</h3>
                  <p class="text-xs text-muted">Includes inactive Examiner records for historical context.</p>
                </div>
              </template>

              <div v-if="examiners.length" class="divide-y divide-default">
                <div
                  v-for="examiner in examiners"
                  :key="examiner.id"
                  class="py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <p class="font-medium">{{ examiner.name || 'Unnamed Examiner' }}</p>
                    <p class="text-sm text-muted">{{ examiner.email || 'No email recorded' }}</p>
                    <p v-if="examiner.facultyName" class="text-xs text-muted">
                      Faculty: {{ examiner.facultyName }}
                    </p>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    <UBadge :color="examiner.is_active ? 'success' : 'neutral'" variant="subtle">
                      {{ examiner.is_active ? 'Active' : 'Inactive' }}
                    </UBadge>
                    <UBadge :color="examiner.hasActiveTeachingFaculty ? 'success' : 'warning'" variant="subtle">
                      {{ examiner.hasActiveTeachingFaculty ? 'Active teaching Faculty' : 'No active teaching Faculty match' }}
                    </UBadge>
                  </div>
                </div>
              </div>
              <p v-else class="text-sm text-muted py-4">No Examiners match these filters.</p>
            </UCard>

            <UCard>
              <template #header>
                <div>
                  <h3 class="font-semibold">Current course allocations</h3>
                  <p class="text-xs text-muted">Course-level access currently held by each Examiner.</p>
                </div>
              </template>

              <div v-if="currentCourses.length" class="space-y-3">
                <div
                  v-for="row in currentCourses"
                  :key="`${row.examiner_id}:${row.scope}:${row.canvas_course_id}`"
                  class="border-b border-default pb-3 last:border-0"
                >
                  <div class="flex flex-wrap justify-between gap-2">
                    <div>
                      <p class="font-medium">{{ row.examinerName || 'Unknown Examiner' }}</p>
                      <p class="text-sm">{{ row.courseName || `Canvas course ${row.canvas_course_id}` }}</p>
                      <p class="text-xs text-muted">{{ scopeLabel(row.scope) }} · Course ID {{ row.canvas_course_id }}</p>
                    </div>
                    <div class="text-right text-xs text-muted">
                      <p>Granted by {{ row.assigned_by || 'Unknown' }}</p>
                      <p>{{ formatDate(row.assigned_at) }}</p>
                    </div>
                  </div>
                </div>
              </div>
              <p v-else class="text-sm text-muted py-4">No current course allocations match these filters.</p>
            </UCard>

            <UCard>
              <template #header>
                <div>
                  <h3 class="font-semibold">Current individual assessment allocations</h3>
                  <p class="text-xs text-muted">Specific assessment access, including its original grant metadata.</p>
                </div>
              </template>

              <div v-if="currentAssignments.length" class="space-y-3">
                <div
                  v-for="row in currentAssignments"
                  :key="`${row.examiner_id}:${row.scope}:${row.canvas_course_id}:${row.canvas_assignment_id}`"
                  class="border-b border-default pb-3 last:border-0"
                >
                  <div class="flex flex-wrap justify-between gap-2">
                    <div>
                      <p class="font-medium">{{ row.examinerName || 'Unknown Examiner' }}</p>
                      <p class="text-sm">{{ row.assignmentName || `Assignment ${row.canvas_assignment_id}` }}</p>
                      <p class="text-xs text-muted">
                        {{ row.courseName || `Course ${row.canvas_course_id}` }} · {{ scopeLabel(row.scope) }}
                      </p>
                    </div>
                    <div class="text-right text-xs text-muted">
                      <p>Granted by {{ row.assigned_by || 'Unknown' }}</p>
                      <p>{{ formatDate(row.assigned_at) }}</p>
                    </div>
                  </div>
                </div>
              </div>
              <p v-else class="text-sm text-muted py-4">No current individual allocations match these filters.</p>
            </UCard>
          </section>

          <section v-else-if="activeTab === 'history'">
            <UCard>
              <template #header>
                <div>
                  <h3 class="font-semibold">Allocation audit history</h3>
                  <p class="text-xs text-muted">
                    Events are ordered newest first. The event actor is the administrator who performed the change.
                  </p>
                </div>
              </template>

              <div v-if="auditEvents.length" class="space-y-4">
                <div
                  v-for="event in auditEvents"
                  :key="event.id"
                  class="border-b border-default pb-4 last:border-0"
                >
                  <div class="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p class="font-medium">{{ actionLabel(event.action) }}</p>
                      <p class="text-sm text-muted">
                        {{ event.examinerName || event.examinerEmail || 'Unknown Examiner' }}
                        <span v-if="event.scope"> · {{ scopeLabel(event.scope) }}</span>
                      </p>
                      <p v-if="event.courseName || event.canvas_course_id" class="text-sm">
                        {{ event.courseName || `Course ${event.canvas_course_id}` }}
                      </p>
                      <p v-if="event.assignmentName || event.canvas_assignment_id" class="text-sm">
                        {{ event.assignmentName || `Assignment ${event.canvas_assignment_id}` }}
                      </p>
                    </div>
                    <div class="text-right">
                      <UBadge
                        :color="event.action.endsWith('_removed') ? 'warning' : 'success'"
                        variant="subtle"
                      >
                        {{ eventStatus(event.action) }}
                      </UBadge>
                      <p class="text-xs text-muted mt-1">{{ formatDate(event.created_at) }}</p>
                    </div>
                  </div>
                  <p class="text-xs text-muted mt-2">Change performed by: {{ event.actor_email }}</p>
                  <p v-if="eventDetail(event)" class="text-xs text-muted mt-1">
                    {{ eventDetail(event) }}
                  </p>
                </div>
              </div>
              <p v-else class="text-sm text-muted py-4">No audit events match these filters.</p>
            </UCard>
          </section>

          <section v-else-if="activeTab === 'progress'" class="space-y-4">
            <UAlert
              color="info"
              variant="subtle"
              :description="report.progressNote"
            />
            <UCard>
              <template #header>
                <div>
                  <h3 class="font-semibold">Live grading progress</h3>
                  <p class="text-xs text-muted">Calculated from current allocations and latest captured submissions.</p>
                </div>
              </template>

              <div v-if="progressRows.length" class="space-y-4">
                <div
                  v-for="row in progressRows"
                  :key="`${row.examinerId}:${row.scope}`"
                  class="border-b border-default pb-4 last:border-0"
                >
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p class="font-medium">{{ row.examinerName || 'Unknown Examiner' }}</p>
                      <p class="text-xs text-muted">{{ row.examinerEmail }} · {{ scopeLabel(row.scope) }}</p>
                    </div>
                    <p class="text-sm font-semibold tabular-nums">
                      {{ row.gradedCount }} / {{ row.eligibleCount }} graded · {{ progressPercent(row) }}%
                    </p>
                  </div>
                  <div class="h-2 rounded-full bg-elevated overflow-hidden mt-3">
                    <div
                      class="h-full rounded-full bg-primary"
                      :style="{ width: `${progressPercent(row)}%` }"
                    />
                  </div>
                  <div class="grid grid-cols-3 gap-2 mt-3 text-sm">
                    <div>
                      <p class="text-xs text-muted">Eligible</p>
                      <p class="font-medium">{{ row.eligibleCount }}</p>
                    </div>
                    <div>
                      <p class="text-xs text-muted">Remaining</p>
                      <p class="font-medium">{{ row.remainingCount }}</p>
                    </div>
                    <div>
                      <p class="text-xs text-muted">Published</p>
                      <p class="font-medium">{{ row.publishedCount }}</p>
                    </div>
                  </div>
                  <p class="text-xs text-muted mt-2">Calculated {{ formatDate(row.calculatedAt) }}</p>
                </div>
              </div>
              <p v-else class="text-sm text-muted py-4">No live progress rows match these filters.</p>
            </UCard>
          </section>

          <section v-else-if="activeTab === 'declarations'">
            <UCard>
              <template #header>
                <div>
                  <h3 class="font-semibold">Completion declarations</h3>
                  <p class="text-xs text-muted">
                    Immutable snapshots recorded when an Examiner submitted a completion declaration.
                  </p>
                </div>
              </template>

              <div v-if="declarations.length" class="space-y-4">
                <div
                  v-for="declaration in declarations"
                  :key="declaration.id"
                  class="border-b border-default pb-4 last:border-0"
                >
                  <div class="flex flex-wrap justify-between gap-2">
                    <div>
                      <p class="font-medium">{{ declaration.examinerName || 'Unknown Examiner' }}</p>
                      <p class="text-xs text-muted">
                        {{ declaration.examinerEmail }} · {{ scopeLabel(declaration.scope) }}
                      </p>
                    </div>
                    <p class="text-xs text-muted">{{ formatDate(declaration.declared_at) }}</p>
                  </div>
                  <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
                    <div>
                      <p class="text-xs text-muted">Eligible</p>
                      <p class="text-lg font-semibold">{{ declaration.eligible_count }}</p>
                    </div>
                    <div>
                      <p class="text-xs text-muted">Graded</p>
                      <p class="text-lg font-semibold">{{ declaration.graded_count }}</p>
                    </div>
                    <div>
                      <p class="text-xs text-muted">Remaining</p>
                      <p class="text-lg font-semibold">{{ declaration.remaining_count }}</p>
                    </div>
                    <div>
                      <p class="text-xs text-muted">Published</p>
                      <p class="text-lg font-semibold">{{ declaration.published_count }}</p>
                    </div>
                  </div>
                  <div v-if="declaration.explanation" class="mt-3 rounded-md bg-elevated p-3">
                    <p class="text-xs font-medium text-muted mb-1">Examiner explanation</p>
                    <p class="text-sm whitespace-pre-wrap">{{ declaration.explanation }}</p>
                  </div>
                  <p class="text-xs text-muted mt-2">Submitted by {{ declaration.submitted_by }}</p>
                </div>
              </div>
              <p v-else class="text-sm text-muted py-4">No completion declarations match these filters.</p>
            </UCard>
          </section>
        </template>

        <UAlert
          v-else
          color="warning"
          variant="subtle"
          title="Report unavailable"
          description="The Examiner history report could not be loaded. Use Refresh report to try again."
        />
      </div>
    </template>
  </UDashboardPanel>
</template>
