<script setup lang="ts">
import { CACHE_KEYS } from "~/composables/useCacheInvalidation";

definePageMeta({ layout: "custom", middleware: ["auth", "student-only"] })

const { data, status } = useFetch("/api/student/duplicate-tracks", {
  key: CACHE_KEYS.STUDENT_EXTRA_TRACKS,
})
const duplicateRows = computed(() => data.value?.data || [])
const extraTracks = computed(() => data.value?.extra_tracks || [])
const loading = computed(() => status.value === "pending")

function formatDate(value: string) {
  if (!value) return ""
  return new Date(value).toLocaleString()
}
</script>

<template>
  <UDashboardPanel id="extraTracks">
    <template #header>
      <UDashboardNavbar title="Extra Tracks">
        <template #leading><UDashboardSidebarCollapse /></template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div class="max-w-3xl mx-auto w-full">
        <p class="text-muted text-[15px] text-pretty mb-5">
          Your optional Qwasar tracks and their observed progress appear here separately.
          They do not change your primary programme progress or award SIS project completion.
        </p>
        <div v-if="loading" class="text-center text-sm text-muted py-8">Loading...</div>
        <template v-else>
          <h2 class="font-medium text-highlighted mb-3">Extra track enrolments</h2>
          <div v-if="extraTracks.length">
            <UCard v-for="track in extraTracks" :key="track.id" variant="subtle" class="mb-3">
              <div class="flex items-start justify-between gap-3">
                <div>
                  <p class="font-medium text-highlighted">{{ track.track_name }}</p>
                  <p class="text-xs text-muted">Qwasar label: {{ track.raw_track_label }}</p>
                </div>
                <div class="text-right">
                  <UBadge color="info" variant="subtle">
                    {{ track.progress_percentage == null ? "Progress unavailable" : `${track.progress_percentage}%` }}
                  </UBadge>
                  <p class="text-xs text-muted mt-2">{{ formatDate(track.scraped_at) }}</p>
                </div>
              </div>
              <div class="mt-3">
                <p class="text-xs text-muted mb-2">
                  Observed Qwasar projects — informational only
                </p>
                <div v-if="track.observed_projects?.length" class="grid gap-2">
                  <div v-for="project in track.observed_projects" :key="project.project_slug"
                    class="flex items-center justify-between gap-3 text-sm">
                    <span>{{ project.project_name || project.project_slug }}</span>
                    <UBadge :color="project.completion_status === 'COMPLETED' ? 'success' : 'warning'"
                      variant="subtle">{{ project.completion_status }}</UBadge>
                  </div>
                </div>
                <p v-else class="text-sm text-muted">No project observations available.</p>
              </div>
            </UCard>
          </div>
          <p v-else class="text-sm text-muted py-3">No extra-track enrolments recorded.</p>

          <h2 class="font-medium text-highlighted mt-7 mb-3">Duplicate / overlapping entries</h2>
          <div v-if="duplicateRows.length">
            <UCard v-for="row in duplicateRows" :key="row.id" variant="subtle" class="mb-3">
              <div class="flex items-center justify-between gap-2 mb-3">
                <p class="font-medium text-highlighted">{{ row.season_name }}</p>
                <span class="text-xs text-muted">{{ formatDate(row.scraped_at) }}</span>
              </div>
              <div class="grid grid-cols-2 gap-4">
                <div>
                  <p class="text-xs text-muted mb-1">Counted track</p>
                  <p class="text-sm">{{ row.kept_raw_label }}</p>
                  <UBadge color="success" variant="subtle" class="mt-1">
                    {{ row.kept_progress_percentage }}%
                  </UBadge>
                </div>
                <div>
                  <p class="text-xs text-muted mb-1">Other track (not counted)</p>
                  <p class="text-sm">{{ row.discarded_raw_label }}</p>
                  <UBadge color="neutral" variant="subtle" class="mt-1">
                    {{ row.discarded_progress_percentage }}%
                  </UBadge>
                </div>
              </div>
            </UCard>
          </div>
          <p v-else class="text-sm text-muted py-3">No duplicate or overlapping entries.</p>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
