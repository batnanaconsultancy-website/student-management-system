<script setup lang="ts">
definePageMeta({ layout: "default", middleware: ["admin"] })

const { data, status, refresh } = useFetch("/api/admin/duplicate-tracks")
const duplicateRows = computed(() => data.value?.data || [])
const extraTracks = computed(() => data.value?.extra_tracks || [])
const loading = computed(() => status.value === "pending")

const duplicateColumns = [
  { accessorKey: "student_first_name", header: "Student" },
  { accessorKey: "student_email", header: "Email" },
  { accessorKey: "season_name", header: "Season" },
  { accessorKey: "kept_raw_label", header: "Counted track" },
  { accessorKey: "kept_progress_percentage", header: "Counted %" },
  { accessorKey: "discarded_raw_label", header: "Other track" },
  { accessorKey: "discarded_progress_percentage", header: "Other %" },
  { accessorKey: "scraped_at", header: "Last updated" },
]

function formatDate(value: string) {
  if (!value) return ""
  return new Date(value).toLocaleString()
}
</script>

<template>
  <div class="mt-6 w-full">
    <div class="flex items-center justify-between">
      <div>
        <h1 class="text-highlighted font-medium text-left w-full">Extra Course Tracking</h1>
        <p class="text-muted text-[15px] text-pretty mt-1">
          Optional Qwasar tracks are recorded separately and do not change primary-programme
          progress. Duplicate or overlapping season entries are shown in a separate report.
        </p>
      </div>
      <UButton icon="i-lucide-refresh-cw" color="neutral" variant="outline"
        :loading="loading" @click="refresh()">Refresh</UButton>
    </div>

    <h2 class="text-lg font-medium mt-6 mb-3">Extra track enrolments</h2>
    <div v-if="extraTracks.length" class="grid gap-3">
      <UCard v-for="track in extraTracks" :key="track.id" variant="subtle">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p class="font-medium text-highlighted">
              {{ track.student_first_name }} {{ track.student_last_name }}
            </p>
            <p class="text-xs text-muted">@{{ track.student_username }} · {{ track.student_email }}</p>
            <p class="text-sm mt-2">{{ track.track_name }}</p>
            <p class="text-xs text-muted">Qwasar label: {{ track.raw_track_label }}</p>
          </div>
          <div class="text-right">
            <UBadge color="info" variant="subtle">{{ track.progress_percentage }}%</UBadge>
            <p class="text-xs text-muted mt-2">{{ formatDate(track.scraped_at) }}</p>
          </div>
        </div>
        <div class="mt-3">
          <p class="text-xs font-medium text-muted mb-2">
            Observed projects (Qwasar status only; no SIS completion credit)
          </p>
          <div v-if="track.observed_projects?.length" class="grid gap-1">
            <div v-for="project in track.observed_projects" :key="project.project_slug"
              class="flex justify-between gap-3 text-sm">
              <span>{{ project.project_name || project.project_slug }}</span>
              <UBadge :color="project.completion_status === 'COMPLETED' ? 'success' : 'warning'"
                variant="subtle">{{ project.completion_status }}</UBadge>
            </div>
          </div>
          <p v-else class="text-sm text-muted">No project observations available.</p>
        </div>
      </UCard>
    </div>
    <p v-else-if="!loading" class="text-sm text-muted py-4">No extra-track enrolments recorded.</p>

    <h2 class="text-lg font-medium mt-8 mb-3">Duplicate / overlapping season entries</h2>
    <UCard variant="subtle">
      <UTable :data="duplicateRows" :columns="duplicateColumns" :loading="loading">
        <template #student_first_name-cell="{ row }">
          <div class="font-medium text-highlighted">
            {{ row.original.student_first_name }} {{ row.original.student_last_name }}
          </div>
          <div class="text-xs text-muted">@{{ row.original.student_username }}</div>
        </template>
        <template #kept_progress_percentage-cell="{ row }">
          <UBadge color="success" variant="subtle">{{ row.original.kept_progress_percentage }}%</UBadge>
        </template>
        <template #discarded_progress_percentage-cell="{ row }">
          <UBadge color="neutral" variant="subtle">{{ row.original.discarded_progress_percentage }}%</UBadge>
        </template>
        <template #scraped_at-cell="{ row }">{{ formatDate(row.original.scraped_at) }}</template>
      </UTable>
      <p v-if="!loading && !duplicateRows.length" class="text-center text-sm text-muted py-5">
        No duplicate or overlapping entries.
      </p>
    </UCard>
  </div>
</template>
