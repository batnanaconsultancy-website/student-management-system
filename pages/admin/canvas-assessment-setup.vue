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
const assessmentExaminerCourses = ref<any[]>([])
const assessmentExaminerAssignments = ref<any[]>([])
const facultySearchTerm = ref('')
const facultySearchResults = ref<any[]>([])
const facultySearchLoading = ref(false)
const selectedFaculty = ref<any | null>(null)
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

const selectedExaminerId = computed(() => selectedFaculty.value?.examiner?.id || null)

const selectedFacultyHasScope = computed(() =>
  Boolean(selectedExaminerId.value && assessmentExaminerScopes.value.some((row: any) =>
    row.examiner_id === selectedExaminerId.value && row.scope === assessmentScope.value
  ))
)

const selectedFacultyHasCourse = computed(() =>
  Boolean(selectedExaminerId.value && assessmentCourseId.value
    && assessmentExaminerCourses.value.some((row: any) =>
      row.examiner_id === selectedExaminerId.value
      && row.scope === assessmentScope.value
      && Number(row.canvas_course_id) === Number(assessmentCourseId.value)
    ))
)

const selectedFacultyCanReceiveAllocations = computed(() =>
  Boolean(
    selectedExaminerId.value
    && selectedFaculty.value?.examiner?.isActive
    && !selectedFaculty.value?.examinerConflict
    && selectedFacultyHasScope.value
  )
)

function examinerHasAssignment(assignmentId: number) {
  return Boolean(selectedExaminerId.value && assessmentExaminerAssignments.value.some((row: any) =>
    row.examiner_id === selectedExaminerId.value
    && row.scope === assessmentScope.value
    && Number(row.canvas_course_id) === Number(assessmentCourseId.value)
    && Number(row.canvas_assignment_id) === Number(assignmentId)
  ))
}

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
    assessmentExaminerCourses.value = res?.data?.examinerCourses || []
    assessmentExaminerAssignments.value = res?.data?.examinerAssignments || []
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
  assessmentExaminerCourses.value = res?.data?.examinerCourses || []
  assessmentExaminerAssignments.value = res?.data?.examinerAssignments || []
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

async function searchFaculty() {
  const query = facultySearchTerm.value.trim()
  if (query.length < 2) {
    showError('Faculty search needs more characters', 'Enter at least two characters.')
    return
  }

  facultySearchLoading.value = true
  try {
    const res: any = await $fetch('/api/admin/canvas/assessment-examiner-faculty', {
      query: { q: query },
    })
    facultySearchResults.value = res?.data || []
  } catch (err: any) {
    showError('Could not search Faculty', err?.data?.statusMessage || err.message)
  } finally {
    facultySearchLoading.value = false
  }
}

function selectFaculty(faculty: any) {
  selectedFaculty.value = faculty
}

async function saveExaminerScope(assigned: boolean) {
  if (!selectedFaculty.value) return

  assessmentSaveBusy.value = 'examiner-scope'
  try {
    const response: any = await $fetch('/api/admin/canvas/assessment-examiner', {
      method: 'POST',
      body: {
        facultyId: selectedFaculty.value.id,
        scope: assessmentScope.value,
        assigned,
      },
    })
    const result = response?.data || response

    if (assigned && result?.examinerId) {
      selectedFaculty.value = {
        ...selectedFaculty.value,
        examiner: { id: result.examinerId, isActive: true },
        examinerConflict: false,
      }
    }

    await refreshAssessmentConfig()
    showSuccess('Examiner scope updated', assigned
      ? 'Faculty member now has this Canvas assessment scope.'
      : 'Canvas scope access and its individual allocations have been removed.')
  } catch (err: any) {
    showError('Could not update Examiner scope', err?.data?.statusMessage || err.message)
  } finally {
    assessmentSaveBusy.value = null
  }
}

async function saveExaminerCourse(assigned: boolean) {
  if (!selectedFacultyCanReceiveAllocations.value || !assessmentCourseId.value) return

  assessmentSaveBusy.value = 'examiner-course'
  try {
    await $fetch('/api/admin/canvas/assessment-examiner-course', {
      method: 'POST',
      body: {
        examinerId: selectedExaminerId.value,
        scope: assessmentScope.value,
        canvasCourseId: assessmentCourseId.value,
        assigned,
      },
    })
    await refreshAssessmentConfig()
    showSuccess('Examiner course allocation updated', assigned
      ? 'This Examiner can now access the allocated course assessments.'
      : 'The course allocation and its individual assignment allocations have been removed.')
  } catch (err: any) {
    showError('Could not update Examiner course allocation', err?.data?.statusMessage || err.message)
  } finally {
    assessmentSaveBusy.value = null
  }
}

async function bulkAllocateExaminerAssessments() {
  if (!selectedFacultyCanReceiveAllocations.value || !selectedFacultyHasCourse.value
    || !assessmentCourseEnabled.value || !assessmentCourseId.value
    || !selectedExaminerId.value || selectedAssessmentAssignmentCount.value === 0) return

  assessmentSaveBusy.value = 'examiner-bulk'
  try {
    const result = await $fetch('/api/admin/canvas/assessment-examiner-bulk-assign', {
      method: 'POST',
      body: {
        examinerId: selectedExaminerId.value,
        scope: assessmentScope.value,
        canvasCourseId: assessmentCourseId.value,
      },
    })
    await refreshAssessmentConfig()
    const allocation = result?.data || {}
    showSuccess(
      'Bulk Examiner allocation completed',
      `${allocation.newAllocations ?? 0} new allocations created; ${allocation.alreadyAllocated ?? 0} were already allocated across ${allocation.selectedAssessments ?? selectedAssessmentAssignmentCount.value} selected assessments.`
    )
  } catch (err: any) {
    showError('Could not bulk allocate Examiner assessments', err?.data?.statusMessage || err.message)
  } finally {
    assessmentSaveBusy.value = null
  }
}

async function saveExaminerAssignment(assignment: any, assigned: boolean) {
  if (!selectedFacultyCanReceiveAllocations.value || !selectedFacultyHasCourse.value || !assessmentCourseId.value) return
  if (!assignment.isAssessment) return

  assessmentSaveBusy.value = `examiner-assignment:${assignment.id}`
  try {
    await $fetch('/api/admin/canvas/assessment-examiner-assignment', {
      method: 'POST',
      body: {
        examinerId: selectedExaminerId.value,
        scope: assessmentScope.value,
        canvasCourseId: assessmentCourseId.value,
        canvasAssignmentId: assignment.id,
        assigned,
      },
    })
    await refreshAssessmentConfig()
    showSuccess('Examiner assignment allocation updated', assigned
      ? 'The Examiner is assigned to this assessment.'
      : 'The Examiner allocation for this assessment has been removed.')
  } catch (err: any) {
    showError('Could not update Examiner assignment allocation', err?.data?.statusMessage || err.message)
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
          <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <p class="text-sm text-muted">
              Manage Examiner access and review allocation history and grading progress.
            </p>
            <UButton
              to="/admin/canvas-assessment-examiner-history"
              color="neutral"
              variant="outline"
              icon="i-lucide-history"
            >
              Examiner history &amp; progress
            </UButton>
          </div>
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

                <div
                  v-if="assessmentCourseId && assessmentCourseEnabled && selectedFacultyCanReceiveAllocations"
                  class="flex items-center justify-between gap-3 rounded-lg border border-default p-3"
                >
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-highlighted">Assign this course to selected Examiner</p>
                    <p class="text-xs text-muted">
                      Individual course access for {{ selectedFaculty?.name }}. Assignment-level access is configured separately below.
                    </p>
                  </div>
                  <USwitch
                    :model-value="selectedFacultyHasCourse"
                    :disabled="assessmentSaveBusy === 'examiner-course'"
                    @update:model-value="saveExaminerCourse"
                  />
                </div>
                <div
                  v-else-if="assessmentCourseId && assessmentCourseEnabled && selectedFaculty && selectedFacultyHasScope && !selectedFacultyCanReceiveAllocations"
                  class="rounded-lg border border-dashed border-default p-3 text-xs text-warning"
                >
                  This Examiner identity is inactive or conflicted. Resolve the identity before granting new course or assignment access.
                </div>
                <div
                  v-else-if="assessmentCourseId && assessmentCourseEnabled && selectedFaculty && !selectedFacultyHasScope"
                  class="rounded-lg border border-dashed border-default p-3 text-xs text-muted"
                >
                  Assign the selected Faculty member to the current scope before granting course access.
                </div>
              </div>
            </UCard>

            <UCard>
              <h3 class="font-semibold text-highlighted">Find and assign an Examiner</h3>
              <p class="text-xs text-muted mt-1 mb-3">
                Search the active teaching Faculty directory. An existing Examiner identity is reused; a new one is created only when a scope is assigned. This does not change Final Project allocations.
              </p>

              <form class="flex flex-col sm:flex-row gap-2 mb-3" @submit.prevent="searchFaculty">
                <UInput
                  v-model="facultySearchTerm"
                  icon="i-lucide-search"
                  placeholder="Search Faculty name or email"
                  class="flex-1"
                />
                <UButton type="submit" :loading="facultySearchLoading" :disabled="facultySearchTerm.trim().length < 2">
                  Search Faculty
                </UButton>
              </form>

              <div v-if="facultySearchLoading" class="text-sm text-muted py-3">
                Searching active teaching Faculty…
              </div>
              <div v-else-if="facultySearchResults.length" class="divide-y divide-default border-y border-default mb-4">
                <button
                  v-for="faculty in facultySearchResults"
                  :key="faculty.id"
                  type="button"
                  class="w-full flex items-center justify-between gap-3 py-2.5 text-left hover:bg-elevated/50"
                  :class="selectedFaculty?.id === faculty.id ? 'bg-elevated' : ''"
                  @click="selectFaculty(faculty)"
                >
                  <span class="min-w-0">
                    <span class="block text-sm font-medium text-highlighted">{{ faculty.name }}</span>
                    <span class="block text-xs text-muted truncate">{{ faculty.email }}</span>
                  </span>
                  <UBadge v-if="faculty.examinerConflict" color="error" variant="subtle">Identity conflict</UBadge>
                  <UBadge v-else-if="faculty.examiner && !faculty.examiner.isActive" color="warning" variant="subtle">Inactive Examiner</UBadge>
                  <UBadge v-else-if="faculty.examiner" color="success" variant="subtle">Existing Examiner</UBadge>
                  <UBadge v-else color="neutral" variant="subtle">No Examiner yet</UBadge>
                </button>
              </div>
              <div v-else-if="facultySearchTerm.trim().length >= 2" class="text-sm text-muted py-3">
                No active teaching Faculty matched this search.
              </div>

              <div v-if="selectedFaculty" class="rounded-lg border border-default p-3 space-y-3">
                <div>
                  <p class="text-sm font-semibold text-highlighted">{{ selectedFaculty.name }}</p>
                  <p class="text-xs text-muted">{{ selectedFaculty.email }}</p>
                  <p v-if="selectedFaculty.examiner?.id" class="text-xs text-muted mt-1">
                    Examiner ID: {{ selectedFaculty.examiner.id }}
                  </p>
                </div>

                <div v-if="selectedFaculty.examinerConflict" class="text-sm text-error">
                  Multiple Examiner records match this Faculty email. Resolve the identity conflict before changing access.
                </div>
                <div v-else-if="selectedFaculty.examiner && !selectedFaculty.examiner.isActive" class="text-sm text-warning">
                  This Faculty member has an inactive Examiner record. It will not be reactivated automatically, and new course or assignment allocations are blocked.
                </div>

                <div class="flex items-center justify-between gap-3 border-t border-default pt-3">
                  <div>
                    <p class="text-sm font-medium text-highlighted">
                      {{ assessmentScope === 'canvas_bachelor' ? 'Canvas Bachelor' : 'Canvas Masters' }} scope
                    </p>
                    <p class="text-xs text-muted">Required before assigning individual courses.</p>
                  </div>
                  <USwitch
                    :model-value="selectedFacultyHasScope"
                    :disabled="assessmentSaveBusy === 'examiner-scope'
                      || selectedFaculty.examinerConflict
                      || (selectedFaculty.examiner && !selectedFaculty.examiner.isActive && !selectedFacultyHasScope)"
                    @update:model-value="saveExaminerScope"
                  />
                </div>

                <div v-if="selectedFacultyHasScope" class="text-xs text-success">
                  Scope assigned. Select a globally enabled course to manage this Examiner's individual course access.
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

              <div v-if="selectedFaculty" class="flex flex-wrap items-center justify-between gap-3 mb-3">
                <p class="text-xs text-muted">
                  Bulk allocation applies to all globally enabled assessments in this course and scope.
                </p>
                <UButton
                  size="sm"
                  icon="i-lucide-list-check"
                  :loading="assessmentSaveBusy === 'examiner-bulk'"
                  :disabled="!selectedFacultyCanReceiveAllocations
                    || !selectedFacultyHasCourse
                    || !assessmentCourseEnabled
                    || !assessmentCourseId
                    || selectedAssessmentAssignmentCount === 0
                    || assessmentSaveBusy !== null"
                  @click="bulkAllocateExaminerAssessments"
                >
                  Allocate all selected assessments ({{ selectedAssessmentAssignmentCount }})
                </UButton>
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
                <div
                  v-for="assignment in filteredAssessmentAssignments"
                  :key="assignment.id"
                  class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3"
                >
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-highlighted">{{ assignment.name }}</p>
                    <p class="text-xs text-muted">
                      ID {{ assignment.id }} · {{ assignment.pointsPossible ?? '—' }} points
                      <span v-if="assignment.dueAt"> · Due {{ formatDate(assignment.dueAt) }}</span>
                    </p>
                  </div>

                  <div class="flex flex-wrap items-center gap-4 sm:justify-end">
                    <div class="flex items-center gap-2">
                      <span class="text-xs text-muted">Global assessment</span>
                      <USwitch
                        :model-value="assignment.isAssessment"
                        :disabled="assessmentSaveBusy === `assignment:${assignment.id}`"
                        @update:model-value="saveAssessmentAssignment(assignment, $event)"
                      />
                    </div>

                    <div
                      v-if="selectedFaculty"
                      class="flex items-center gap-2"
                    >
                      <span class="text-xs text-muted">Examiner access</span>
                      <USwitch
                        :model-value="examinerHasAssignment(assignment.id)"
                        :disabled="!selectedFacultyCanReceiveAllocations
                          || !selectedFacultyHasCourse
                          || !assignment.isAssessment
                          || assessmentSaveBusy === `examiner-assignment:${assignment.id}`"
                        @update:model-value="saveExaminerAssignment(assignment, $event)"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </UCard>
          </div>
        </div>
    </template>
  </UDashboardPanel>
</template>
