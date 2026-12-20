<script setup lang="ts">
import type { NavigationMenuItem } from "@nuxt/ui";
import UserMenuAdmin from "~/components/admin/UserMenuAdmin.vue";

const supabase = useSupabaseClient();
const appConfig = useAppConfig();

const userName = ref("");
const userImg = ref("");

const mainLinks: NavigationMenuItem[] = [
  {
    label: "Dashboard",
    to: "/admin/dashboard",
    ariaLabel: "Dashboard",
    icon: "i-lucide-lab:house-roof",
    tooltip: {
      text: "Dashboard",
    },
  },
  {
    label: "Guidance Inbox",
    to: "/admin/guidance-inbox",
    ariaLabel: "Guidance Inbox",
    icon: "i-lucide-life-buoy",
    tooltip: {
      text: "Guidance Inbox",
    },
  },
  {
    label: "Student Issues",
    to: "/admin/student-issues",
    ariaLabel: "Student Issues",
    icon: "i-lucide-flag",
    tooltip: {
      text: "Student Issues",
    },
  },
  {
    label: "Attendance",
    to: "/admin/attendance",
    ariaLabel: "Attendance",
    icon: "i-lucide-clipboard-check",
    tooltip: {
      text: "Attendance",
    },
  },
  {
    label: "Canvas",
    icon: "i-lucide-graduation-cap",
    ariaLabel: "Canvas",
    defaultOpen: false,
    to: "/admin/canvas",
    type: "trigger",
    tooltip: {
      text: "Canvas",
    },
    children: [
      {
        label: "Canvas Bachelors",
        description: "Manage Canvas Bachelors.",
        to: "/admin/canvas",
      },
      {
        label: "Canvas Masters",
        description: "Manage Canvas Masters and attendance.",
        to: "/admin/canvas-masters",
      },
      {
        label: "Assessment Setup",
        description: "Configure assessment courses, assignments and Examiner access.",
        to: "/admin/canvas-assessment-setup",
      },
    ],
  },
  {
    label: "Assessment Management",
    icon: "i-lucide-clipboard-check",
    ariaLabel: "Assessment Management",
    defaultOpen: false,
    to: "/admin/assessment-management",
    type: "trigger",
    tooltip: {
      text: "Manage student assessment evidence and decisions",
    },
    children: [
      {
        label: "Student Assessment",
        description: "Review evidence portfolios and formal assessment decisions.",
        to: "/admin/assessment-management",
      },
      {
        label: "Final Project Assessment",
        description: "Manage Final Project assignments, examiners and assessment history.",
        to: "/admin/final-project-assessment",
      },
    ],
  },
  {
    label: "Analytics",
    icon: "i-pajamas:chart",
    ariaLabel: "Analytics",
    defaultOpen: false,
    to: "/admin/analytics/overall",
    type: "trigger",
    tooltip: {
      text: "Analytics",
    },
    children: [
      {
        label: "Attendance Overall ",
        description: "Overall attendance analytics among all students.",
        to: "/admin/analytics/overall",
      },
      {
        label: "Attendance Cohort ",
        description: "Cohort-based attendance analytics.",
        to: "/admin/analytics/cohort",
      },
    ],
  },
  {
    label: "Cohorts",
    to: "/admin/cohorts",
    ariaLabel: "Cohorts",
    icon: "i-pajamas:group",
    tooltip: {
      text: "Cohorts",
    },
  },
  {
    label: "Managment",
    icon: "i-pajamas:issue-type-maintenance",
    ariaLabel: "Managment",
    defaultOpen: false,
    to: "/admin/managment/students",
    type: "trigger",
    tooltip: {
      text: "Managment",
    },
    children: [
      {
        label: "Students ",
        description: "Manage students information and details.",
        to: "/admin/managment/students",
      },
      {
        label: "Users",
        description: "Preview all users and staff capabilities.",
        to: "/admin/managment/users",
      },
      {
        label: "Seasons ",
        description: "Manage seasons start and end date.",
        to: "/admin/managment/seasons",
      },
      {
        label: "Projects",
        description: "Manage projects start and end date.",
        to: "/admin/managment/pcs-projects",
      },
      {
        label: "Curriculum",
        description: "Create new seasons and projects.",
        icon: "i-lucide-book-open",
        to: "/admin/managment/curriculum",
      },
      {
        label: "Extra Tracks",
        description: "Students tracking an additional season/course.",
        icon: "i-lucide-layers",
        to: "/admin/managment/extra-tracks",
      },
      {
        label: "Meetings",
        description: "Schedule weekly meetings pinned to student calendars.",
        icon: "i-lucide-calendar-clock",
        to: "/admin/managment/meetings",
      },
    ],
  },
];

onMounted(async () => {
  const {
    data: { user },
  } = await supabase.auth.getUser();

  userName.value = user?.user_metadata?.full_name || "Unknown User";

  userImg.value = user?.user_metadata?.picture;

  appConfig.ui.colors.primary = "blue";
  appConfig.ui.colors.neutral = "stone";
});
</script>

<template>
  <UDashboardGroup>
    <UDashboardSidebar
      collapsible
      :ui="{
        footer: 'border-t border-default',
        header: 'flex items-center gap-2',
      }"
    >
      <template #header="{ collapsed }">
        <UAvatar
          src="../public/favicon.png"
          size="xs"
          :class="collapsed ? 'm-auto' : 'ml-2'"
        />

        <p
          v-if="!collapsed"
          class="text-center text-xs xl:text-base font-semibold text-highlighted"
        >
          Amsterdam Tech
        </p>
      </template>

      <template #default="{ collapsed }">
        <UNavigationMenu
          :collapsed="collapsed"
          :items="mainLinks"
          orientation="vertical"
          :ui="{
            childItem: 'mt-1',
            link: 'mt-1',
          }"
        />
      </template>

      <template #footer="{ collapsed }">
        <div class="flex w-full flex-col">
          <RoleSwitcher />

          <UserMenuAdmin
            :collapsed="collapsed"
            :userLabel="userName"
            :userAvatar="userImg"
          />
        </div>
      </template>
    </UDashboardSidebar>

    <div class="flex min-w-0 min-h-0 h-full flex-1 overflow-x-hidden overflow-y-auto">
      <slot />
    </div>
  </UDashboardGroup>
</template>
