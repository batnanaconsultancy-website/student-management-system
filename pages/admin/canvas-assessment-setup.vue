<script setup lang="ts">
definePageMeta({
  layout: 'default',
  middleware: ['admin'],
})

const { showSuccess, showError } = useNotifications()

const courses = ref<any[]>([])
const coursesLoading = ref(false)

const assessmentScope = ref<'canvas_bachelor' | 'canvas_masters'>('canvas_bachelor')
const assessmentCourseId = ref<number | null>(null)
const assessmentCourseEnabled = ref(false)
const assessmentAssignments = ref<any[]>([])
const assessmentAssignmentSearch = ref('')
const assessmentAssignmentFilter = ref<'all' | 'selected' | 'unselected'>('all')
const assessmentExaminers = ref<any[]>([])
const assessmentExaminerScopes = ref<any[]>([])
const assessmentConfigLoading = ref(false)
const assessmentAssignmentsLoading = ref(false)
const assessmentSaveBusy = ref<string | null>(null)
const assessmentCourseRows = ref<any[]>([])

const existingMastersCourseIds = new Set([201, 328, 385, 421, 427, 432, 434, 443, 447, 548])

const assessmentCourseItems = computed(() => courses.value
  .filter((c) => assessmentScope.value !== 'canvas_bachelor' || !existingMastersCourseIds.has(Number(c.id)))
  .map((c) => ({
    label: c.name,
    description: c.course_code || `Canvas course ${c.id}`,
    value: c.id,
  })))

const selectedAssessmentAssignmentCount = computed(() =>
  assessmentAssignments.value.filter((a) => a.isAssessment).length
)
const unselectedAssessmentAssignmentCount = computed(() =>
  assessmentAssignments.value.length - selectedAssessmentAssignmentCount.value
)

const filteredAssessmentAssignments = computed(() => {
  const query = assessmentAssignmentSearch.value.trim().toLowerCase()
  return assessmentAssignments.value.filter((assignment) => {
    if (assessmentAssignmentFilter.value === 'selected' && !assignment.isAssessment) return false
    if (assessmentAssignmentFilter.value === 'unselected' && assignment.isAssessment) return false
    if (!query) return true
    return String(assignment.name || '').toLowerCase().includes(query)
      || String(assignment.id).includes(query)
  })
})

const assessmentScopeItems = [
  { label: 'Canvas Bachelor', value: 'canvas_bachelor' },
  { label: 'Canvas Masters', value: 'canvas_masters' },
]

function syncAssessmentCourseState() {
  const row = assessmentCourseRows.value.find((item: any) =>
    item.scope === assessmentScope.value && Number(item.canvas_course_id) === Number(assessmentCourseId.value)
  )
  assessmentCourseEnabled.value = Boolean(row?.is_enabled)
}

async function fetchCourses() {
  coursesLoading.value = true
  try {
    const res: any = await $fetch('/api/admin/canvas/courses')
    courses.value = res?.data || []
  } catch (err: any) {
    showError('Could not load Canvas courses', err?.data?.statusMessage || err.message)
  } finally {
    coursesLoading.value = false
  }
}

async function fetchAssessmentConfig() {
  assessmentConfigLoading.value = true
  try {
    const res: any = await $fetch('/api/admin/canvas/assessment-config')
    assessmentCourseRows.value = res?.data?.courses || []
    assessmentExaminers.value = res?.data?.examiners || []
    assessmentExaminerScopes.value = res?.data?.examinerScopes || []
    syncAssessmentCourseState()
  } catch (err: any) {
    showError('Could not load assessment configuration', err?.data?.statusMessage || err.message)
  } finally {
    assessmentConfigLoading.value = false
  }
}

async function refreshAssessmentConfig() {
  const res: any = await $fetch('/api/admin/canvas/assessment-config')
  assessmentCourseRows.value = res?.data?.courses || []
  assessmentExaminers.value = res?.data?.examiners || []
  assessmentExaminerScopes.value = res?.data?.examinerScopes || []
  syncAssessmentCourseState()
}

async function loadAssessmentAssignments() {
  assessmentAssignments.value = []
  if (!assessmentCourseId.value || !assessmentCourseEnabled.value) return

  assessmentAssignmentsLoading.value = true
  try {
    const res: any = await $fetch('/api/admin/canvas/assessment-assignments', {
      query: { scope: assessmentScope.value, courseId: assessmentCourseId.value },
    })
    assessmentAssignments.value = res?.data?.assignments || []
  } catch (err: any) {
    showError('Could not load assignments', err?.data?.statusMessage || err.message)
  } finally {
    assessmentAssignmentsLoading.value = false
  }
}

async function saveAssessmentCourse(enabled: boolean) {
  if (!assessmentCourseId.value) return
  assessmentSaveBusy.value = 'course'
  try {
    await $fetch('/api/admin/canvas/assessment-course', {
      method: 'POST',
      body: { scope: assessmentScope.value, canvasCourseId: assessmentCourseId.value, enabled },
    })
    await refreshAssessmentConfig()
    if (enabled) await loadAssessmentAssignments()
    else assessmentAssignments.value = []
    showSuccess('Course configuration saved', enabled
      ? 'Course enabled for this assessment scope.'
      : 'Course removed from this assessment scope.')
  } catch (err: any) {
    showError('Could not save course configuration', err?.data?.statusMessage || err.message)
    assessmentCourseEnabled.value = !enabled
  } finally {
    assessmentSaveBusy.value = null
  }
}

async function saveAssessmentAssignment(assignment: any, selected: boolean) {
  if (!assessmentCourseId.value) return
  assessmentSaveBusy.value = `assignment:${assignment.id}`
  try {
    await $fetch('/api/admin/canvas/assessment-assignment', {
      method: 'POST',
      body: {
        scope: assessmentScope.value,
        canvasCourseId: assessmentCourseId.value,
        canvasAssignmentId: assignment.id,
        isAssessment: selected,
      },
    })
    assignment.isAssessment = selected
  } catch (err: any) {
    showError('Could not save assignment selection', err?.data?.statusMessage || err.message)
  } finally {
    assessmentSaveBusy.value = null
  }
}

function examinerHasScope(examinerId: string) {
  return assessmentExaminerScopes.value.some((row: any) =>
    row.examiner_id === examinerId && row.scope === assessmentScope.value
  )
}

async function saveExaminerScope(examinerId: string, assigned: boolean) {
  assessmentSaveBusy.value = `examiner:${examinerId}`
  try {
    await $fetch('/api/admin/canvas/assessment-examiner', {
      method: 'POST',
      body: { examinerId, scope: assessmentScope.value, assigned },
    })
    await refreshAssessmentConfig()
  } catch (err: any) {
    showError('Could not update Examiner access', err?.data?.statusMessage || err.message)
  } finally {
    assessmentSaveBusy.value = null
  }
}

function formatDate(iso: string | null) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

watch(assessmentScope, () => {
  syncAssessmentCourseState()
  loadAssessmentAssignments()
})

watch(assessmentCourseId, () => {
  syncAssessmentCourseState()
  loadAssessmentAssignments()
})

onMounted(async () => {
  await Promise.all([fetchCourses(), fetchAssessmentConfig()])
})
</script>

<template>
  <UDashboardPanel
    id="canvas-assessment-setup"
    :ui="{
      root: 'relative flex flex-col min-w-0 h-full min-h-0 flex-1 overflow-hidden',
      body: 'flex flex-col min-w-0 min-h-0 flex-1 overflow-x-hidden overflow-y-auto',
    }"
  >
    <template #header>
      <UDashboardNavbar title="Assessment Setup">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div class="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <UCard>
              <div class="flex items-start justify-between gap-3 mb-4">
                <div>
                  <h3 class="font-semibold text-highlighted">Assessment course selection</h3>
                  <p class="text-xs text-muted mt-1">
                    Discoverable Canvas courses are not automatically classified. Enable only the courses that belong in this scope.
                  </p>
                </div>
                <UBadge color="info" variant="subtle">Explicit selection</UBadge>
              </div>

              <div class="space-y-3">
                <div>
                  <label class="text-xs text-muted mb-1.5 block">Assessment scope</label>
                  <USelectMenu v-model="assessmentScope" :items="assessmentScopeItems" value-key="value" class="w-full" />
                </div>
                <div>
                  <label class="text-xs text-muted mb-1.5 block">Canvas course ({{ courses.length }} discovered)</label>
                  <USelectMenu
                    v-model="assessmentCourseId"
                    :items="assessmentCourseItems"
                    value-key="value"
                    searchable
                    placeholder="Search and select a Canvas course"
                    :loading="coursesLoading || assessmentConfigLoading"
                    class="w-full"
                  />
                </div>

                <div v-if="assessmentCourseId" class="flex items-center justify-between rounded-lg border border-default p-3">
                  <div>
                    <p class="text-sm font-medium text-highlighted">Include course in {{ assessmentScope === 'canvas_bachelor' ? 'Canvas Bachelor' : 'Canvas Masters' }}</p>
                    <p class="text-xs text-muted">Disabling a course hides its assignments from the grading workflow.</p>
                  </div>
                  <USwitch
                    :model-value="assessmentCourseEnabled"
                    :disabled="assessmentSaveBusy === 'course'"
                    @update:model-value="saveAssessmentCourse"
                  />
                </div>
              </div>
            </UCard>

            <UCard>
              <h3 class="font-semibold text-highlighted">Examiner scope access</h3>
              <p class="text-xs text-muted mt-1 mb-3">
                Assign active teaching Examiners to this scope. This does not grant access to Final Project assignments.
              </p>
              <div v-if="assessmentConfigLoading" class="text-sm text-muted py-4">Loading Examiners…</div>
              <div v-else-if="assessmentExaminers.length === 0" class="text-sm text-muted py-4">
                No active Examiners found.
              </div>
              <div v-else class="divide-y divide-default">
                <div v-for="examiner in assessmentExaminers" :key="examiner.id" class="flex items-center justify-between gap-3 py-2.5">
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-highlighted">{{ examiner.name || examiner.email }}</p>
                    <p class="text-xs text-muted truncate">{{ examiner.email }}</p>
                  </div>
                  <USwitch
                    :model-value="examinerHasScope(examiner.id)"
                    :disabled="assessmentSaveBusy === `examiner:${examiner.id}`"
                    @update:model-value="saveExaminerScope(examiner.id, $event)"
                  />
                </div>
              </div>
            </UCard>
          </div>

          <UCard class="mt-4">
            <div class="flex flex-wrap items-start justify-between gap-3 mb-3">
              <div>
                <h3 class="font-semibold text-highlighted">Assessment assignment selection</h3>
                <p class="text-xs text-muted mt-1">
                  Assignments are not graded by AI unless explicitly selected. New assignments default to off.
                </p>
              </div>
              <UBadge color="neutral" variant="subtle">
                {{ selectedAssessmentAssignmentCount }} selected
              </UBadge>
            </div>

            <div v-if="!assessmentCourseId" class="text-sm text-muted py-8 text-center">
              Select a course above to configure its assignments.
            </div>
            <div v-else-if="!assessmentCourseEnabled" class="text-sm text-muted py-8 text-center">
              Enable this course in the selected scope before choosing assessment assignments.
            </div>
            <div v-else-if="assessmentAssignmentsLoading" class="text-sm text-muted py-8 text-center">
              Loading assignments from Canvas…
            </div>
            <div v-else-if="assessmentAssignments.length === 0" class="text-sm text-muted py-8 text-center">
              No assignments were found for this course.
            </div>
            <div v-else>
              <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3 text-xs text-muted">
                <span>{{ assessmentAssignments.length }} discovered</span>
                <span>{{ selectedAssessmentAssignmentCount }} selected</span>
                <span>{{ unselectedAssessmentAssignmentCount }} not selected</span>
              </div>

              <UInput
                v-model="assessmentAssignmentSearch"
                icon="i-lucide-search"
                placeholder="Search assignment name or Canvas ID"
                class="w-full mb-3"
              />

              <div class="flex flex-wrap gap-2 mb-3">
                <UButton
                  size="xs"
                  :variant="assessmentAssignmentFilter === 'all' ? 'solid' : 'outline'"
                  @click="assessmentAssignmentFilter = 'all'"
                >
                  All ({{ assessmentAssignments.length }})
                </UButton>
                <UButton
                  size="xs"
                  :variant="assessmentAssignmentFilter === 'selected' ? 'solid' : 'outline'"
                  @click="assessmentAssignmentFilter = 'selected'"
                >
                  Selected ({{ selectedAssessmentAssignmentCount }})
                </UButton>
                <UButton
                  size="xs"
                  :variant="assessmentAssignmentFilter === 'unselected' ? 'solid' : 'outline'"
                  @click="assessmentAssignmentFilter = 'unselected'"
                >
                  Not selected ({{ unselectedAssessmentAssignmentCount }})
                </UButton>
              </div>

              <div v-if="filteredAssessmentAssignments.length === 0" class="text-sm text-muted py-6 text-center">
                No assignments match this search and filter.
              </div>
              <div v-else class="divide-y divide-default">
              <div v-for="assignment in filteredAssessmentAssignments" :key="assignment.id" class="flex items-center justify-between gap-3 py-3">
                <div class="min-w-0">
                  <p class="text-sm font-medium text-highlighted">{{ assignment.name }}</p>
                  <p class="text-xs text-muted">
                    ID {{ assignment.id }} · {{ assignment.pointsPossible ?? '—' }} points
                    <span v-if="assignment.dueAt"> · Due {{ formatDate(assignment.dueAt) }}</span>
                  </p>
                </div>
                <USwitch
                  :model-value="assignment.isAssessment"
                  :disabled="assessmentSaveBusy === `assignment:${assignment.id}`"
                  @update:model-value="saveAssessmentAssignment(assignment, $event)"
                />
              </div>
              </div>
            </div>
          </UCard>
          </div>
        </div>
    </template>
  </UDashboardPanel>
</template>
