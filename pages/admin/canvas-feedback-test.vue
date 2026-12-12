<script setup>
import { computed, onMounted, ref } from 'vue'

definePageMeta({
  layout: 'default',
  middleware: ['admin'],
})

const loading = ref(true)
const busy = ref(false)
const ending = ref(false)
const errorMessage = ref('')
const successMessage = ref('')

const searchTerm = ref('')
const searchResults = ref([])
const selectedStudent = ref(null)
const searching = ref(false)

const courses = ref([])
const selectedCourseId = ref('')

const reason = ref('')
const studentAuthorized = ref(false)
const activeSession = ref(null)

const courseOptions = computed(() =>
  courses.value.map((course) => ({
    value: String(course.canvasCourseId),
    label: `${course.name}${course.courseCode ? ` (${course.courseCode})` : ''} — ${course.assignmentCount} selected assessment(s)`,
  })),
)

function errorText(error, fallback) {
  return error?.data?.statusMessage || error?.statusMessage || fallback
}

async function loadActiveSession() {
  const result = await $fetch('/api/admin/canvas-feedback-test/status', {
    headers: { 'Cache-Control': 'no-cache' },
  })

  activeSession.value = result?.active ? result.data : null
}

async function loadCourses() {
  const result = await $fetch('/api/admin/canvas-feedback-test/courses', {
    headers: { 'Cache-Control': 'no-cache' },
  })

  courses.value = result?.data || []

  if (!selectedCourseId.value && courses.value.length) {
    selectedCourseId.value = String(courses.value[0].canvasCourseId)
  }
}

async function searchStudents() {
  const term = searchTerm.value.trim()
  errorMessage.value = ''
  successMessage.value = ''
  selectedStudent.value = null
  searchResults.value = []

  if (term.length < 2) {
    errorMessage.value = 'Enter at least two characters of the student email.'
    return
  }

  searching.value = true

  try {
    const result = await $fetch('/api/admin/student-view/search', {
      query: { q: term },
    })

    searchResults.value = result?.data || []

    if (!searchResults.value.length) {
      errorMessage.value = 'No matching student email was found.'
    }
  } catch (error) {
    errorMessage.value = errorText(error, 'Student search failed.')
  } finally {
    searching.value = false
  }
}

function selectStudent(student) {
  selectedStudent.value = student
  studentAuthorized.value = false
  errorMessage.value = ''
  successMessage.value = ''
}

async function startTest() {
  errorMessage.value = ''
  successMessage.value = ''

  if (!selectedStudent.value) {
    errorMessage.value = 'Search for and select a student first.'
    return
  }

  if (!selectedCourseId.value) {
    errorMessage.value = 'Select an enabled Bachelor assessment course.'
    return
  }

  if (reason.value.trim().length < 10) {
    errorMessage.value = 'Enter a reason of at least 10 characters.'
    return
  }

  if (!studentAuthorized.value) {
    errorMessage.value = 'Confirm that the student has authorized this test.'
    return
  }

  busy.value = true

  try {
    await $fetch('/api/admin/canvas-feedback-test/start', {
      method: 'POST',
      body: {
        studentEmail: selectedStudent.value.email,
        canvasCourseId: Number(selectedCourseId.value),
        reason: reason.value.trim(),
        studentAuthorized: true,
      },
    })

    await navigateTo('/students/canvas-assessment-feedback')
  } catch (error) {
    errorMessage.value = errorText(error, 'Unable to start the Canvas feedback test.')
    await loadActiveSession().catch(() => {})
  } finally {
    busy.value = false
  }
}

async function resumeTest() {
  await navigateTo('/students/canvas-assessment-feedback')
}

async function endTest() {
  ending.value = true
  errorMessage.value = ''

  try {
    await $fetch('/api/admin/canvas-feedback-test/end', {
      method: 'POST',
    })

    activeSession.value = null
    successMessage.value = 'The Canvas feedback test session has ended.'
    await loadActiveSession()
  } catch (error) {
    errorMessage.value = errorText(error, 'Unable to end the test session.')
  } finally {
    ending.value = false
  }
}

onMounted(async () => {
  try {
    await loadActiveSession()

    if (!activeSession.value) {
      await loadCourses()
    }
  } catch (error) {
    errorMessage.value = errorText(error, 'Unable to load Canvas feedback test settings.')
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-6">
    <div>
      <div class="flex items-center gap-2">
        <UIcon name="i-lucide-clipboard-check" class="size-6" />
        <h1 class="text-2xl font-semibold">Canvas Assessment Feedback Test</h1>
      </div>
      <p class="mt-2 text-sm text-muted">
        Test the student-facing Canvas assessment feedback experience against one
        authorized student account.
      </p>
    </div>

    <UAlert
      color="warning"
      variant="subtle"
      icon="i-lucide-shield-alert"
      title="Administrator test mode"
      description="Sessions last 10 minutes. This test reads the selected student's real Canvas submission history and can generate formative reflection feedback. It does not publish grades, change student identity links, or use the student's normal reflection cooldown."
    />

    <UAlert
      v-if="errorMessage"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :description="errorMessage"
    />

    <UAlert
      v-if="successMessage"
      color="success"
      variant="subtle"
      icon="i-lucide-check-circle"
      :description="successMessage"
    />

    <div v-if="loading" class="rounded-xl border border-default p-6 text-sm text-muted">
      Loading test settings…
    </div>

    <template v-else>
      <section
        v-if="activeSession"
        class="space-y-4 rounded-xl border border-warning/50 p-5"
      >
        <h2 class="text-lg font-semibold">An administrator test session is active</h2>

        <dl class="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt class="text-muted">Student email</dt>
            <dd class="font-medium">{{ activeSession.studentEmail }}</dd>
          </div>
          <div>
            <dt class="text-muted">Canvas course ID</dt>
            <dd class="font-medium">{{ activeSession.canvasCourseId }}</dd>
          </div>
          <div>
            <dt class="text-muted">Started</dt>
            <dd>{{ new Date(activeSession.startedAt).toLocaleString() }}</dd>
          </div>
          <div>
            <dt class="text-muted">Expires</dt>
            <dd>{{ new Date(activeSession.expiresAt).toLocaleString() }}</dd>
          </div>
        </dl>

        <div class="flex flex-wrap gap-2">
          <UButton icon="i-lucide-play" @click="resumeTest">
            Resume feedback test
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-log-out"
            :loading="ending"
            @click="endTest"
          >
            End test session
          </UButton>
        </div>
      </section>

      <section v-else class="space-y-5 rounded-xl border border-default p-5">
        <div>
          <h2 class="text-lg font-semibold">1. Select the student</h2>
          <p class="mt-1 text-sm text-muted">
            Search by the student's SIS email. The server will independently
            verify the matching Canvas account and course enrollment.
          </p>
        </div>

        <form class="flex flex-col gap-2 sm:flex-row" @submit.prevent="searchStudents">
          <UInput
            v-model="searchTerm"
            type="email"
            placeholder="student@example.com"
            autocomplete="off"
            class="flex-1"
          />
          <UButton type="submit" icon="i-lucide-search" :loading="searching">
            Search students
          </UButton>
        </form>

        <div v-if="searchResults.length" class="space-y-2">
          <p class="text-sm font-medium">Select the correct student</p>

          <button
            v-for="student in searchResults"
            :key="student.id"
            type="button"
            class="flex w-full flex-col rounded-lg border p-3 text-left transition-colors hover:bg-elevated"
            :class="selectedStudent?.id === student.id
              ? 'border-primary bg-elevated'
              : 'border-default'"
            @click="selectStudent(student)"
          >
            <span class="font-medium">{{ student.name || 'Student' }}</span>
            <span class="text-sm text-muted">{{ student.email }}</span>
          </button>
        </div>

        <div v-if="selectedStudent" class="rounded-lg bg-elevated p-3 text-sm">
          <span class="text-muted">Selected student:</span>
          <strong class="ml-1">{{ selectedStudent.name || 'Student' }}</strong>
          <span class="ml-1">({{ selectedStudent.email }})</span>
        </div>

        <div class="border-t border-default pt-5">
          <h2 class="text-lg font-semibold">2. Select the assessment course</h2>
          <p class="mt-1 text-sm text-muted">
            Only enabled Bachelor courses with selected assessment assignments are listed.
          </p>

          <div v-if="courseOptions.length" class="mt-3">
            <select
              v-model="selectedCourseId"
              class="w-full rounded-lg border border-default bg-default px-3 py-2 text-sm"
            >
              <option
                v-for="course in courseOptions"
                :key="course.value"
                :value="course.value"
              >
                {{ course.label }}
              </option>
            </select>
          </div>

          <UAlert
            v-else
            class="mt-3"
            color="warning"
            variant="subtle"
            title="No eligible courses found"
            description="Enable a Bachelor assessment course and select at least one assessment assignment in Canvas Assessment Setup."
          />
        </div>

        <div class="border-t border-default pt-5">
          <h2 class="text-lg font-semibold">3. Authorization and test reason</h2>

          <label class="mt-3 block text-sm font-medium" for="canvas-feedback-test-reason">
            Reason for testing
          </label>
          <textarea
            id="canvas-feedback-test-reason"
            v-model="reason"
            rows="3"
            maxlength="1000"
            placeholder="Explain why this student's Canvas feedback experience needs to be tested."
            class="mt-2 w-full rounded-lg border border-default bg-default px-3 py-2 text-sm"
          />

          <label class="mt-4 flex items-start gap-3 text-sm">
            <input
              v-model="studentAuthorized"
              type="checkbox"
              class="mt-1"
            />
            <span>
              The student has explicitly authorized this troubleshooting test.
              I have verified that authorization before proceeding.
            </span>
          </label>
        </div>

        <UAlert
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          description="The test uses a separate administrator session and separate reflection rate limit. It does not create or modify a student identity link, publish grades, or change the student's normal cooldown."
        />

        <UButton
          icon="i-lucide-play"
          :loading="busy"
          :disabled="
            !selectedStudent ||
            !selectedCourseId ||
            !studentAuthorized ||
            reason.trim().length < 10 ||
            !courseOptions.length
          "
          @click="startTest"
        >
          Start Canvas feedback test
        </UButton>
      </section>
    </template>

    <div>
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-lucide-arrow-left"
        to="/admin/dashboard"
      >
        Return to Admin Dashboard
      </UButton>
    </div>
  </div>
</template>
