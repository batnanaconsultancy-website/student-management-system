import tailwindcss from "@tailwindcss/vite";

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: "2025-07-15",

  devtools: { enabled: true },

  modules: [
    "@nuxt/ui",
    "@nuxt/icon",
    "@nuxtjs/supabase",
    "@nuxtjs/color-mode",
    "nuxt-charts",
    "@vueuse/nuxt",
    "@nuxt/fonts",
    "@nuxt/image",
    "nuxt-nodemailer",
  ],
  plugins: [],
  css: ["~/assets/css/main.css"],

  supabase: {
    url: process.env.NUXT_PUBLIC_SUPABASE_URL,
    key: process.env.NUXT_PUBLIC_SUPABASE_KEY,
    serviceKey: process.env.SUPABASE_SERVICE_KEY,
    redirectOptions: {
      login: "/", // User will be redirected to this path if not authenticated or after logout.
      callback: "/auth/confirm", // This is the path the user will be redirect to after supabase login redirection.
      include: undefined, // Routes to include in the redirect. ['/admin(/*)?'] will enable the redirect only for the admin page and all sub-pages.
      exclude: ["/"],
      cookieRedirect: false,
    },
  },

  nodemailer: {
    from:
      process.env.NUXT_NODEMAILER_FROM ||
      '"Student Management System" <notifications@yourdomain.com>',
    host: process.env.NUXT_NODEMAILER_HOST || "smtp.gmail.com",
    port: 587,
    secure: false,
    auth: {
      user: process.env.NUXT_NODEMAILER_AUTH_USER || "",
      pass: process.env.NUXT_NODEMAILER_AUTH_PASS || "",
    },
  },

  runtimeConfig: {
    // Credentials - server-side only for security
    scraperUsername: process.env.SCRAPER_USERNAME,
    scraperPassword: process.env.SCRAPER_PASSWORD,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    canvasDomain: process.env.CANVAS_DOMAIN,
    canvasToken: process.env.CANVAS_TOKEN,
    canvasAccountId: process.env.CANVAS_ACCOUNT_ID,
    openaiApiKey: process.env.OPENAI_API_KEY,
    openaiModel: process.env.OPENAI_MODEL || "gpt-6.2-sol",
    canvasAiWorkerSecret: process.env.CANVAS_AI_WORKER_SECRET,
    finalProjectCanvasSyncSecret: process.env.FINAL_PROJECT_CANVAS_SYNC_SECRET,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    gmailRefreshToken: process.env.GMAIL_REFRESH_TOKEN,
    googleRefreshToken: process.env.GOOGLE_REFRESH_TOKEN,
    mastersAttendanceGoogleClientId:
      process.env.MASTERS_ATTENDANCE_GOOGLE_CLIENT_ID,
    mastersAttendanceGoogleClientSecret:
      process.env.MASTERS_ATTENDANCE_GOOGLE_CLIENT_SECRET,
    mastersAttendanceRefreshToken: process.env.MASTERS_ATTENDANCE_REFRESH_TOKEN,
    meetAttendanceStart: process.env.MEET_ATTENDANCE_START,
    mastersAttendanceSpreadsheetId:
      process.env.MASTERS_ATTENDANCE_SPREADSHEET_ID,
    // Shared secret with the AI Mentor (Anam) backend â€” required on the
    // `x-mentor-secret` header for /api/mentor/* server-to-server calls.
    // Must match MENTOR_API_SECRET in the AI Mentor app's env.
    mentorApiSecret: process.env.MENTOR_API_SECRET,
    deploymentCommit: process.env.NUXT_DEPLOYMENT_COMMIT || "unknown",
    // Keys within public are also exposed client-side.
    // googleClientSecret intentionally does NOT live here -- it used to,
    // which meant Nuxt baked the Google OAuth client secret into the
    // public JS bundle. The secret now only exists in the private half
    // of runtimeConfig above (googleClientSecret), used exclusively by
    // server/api/auth/refresh-google-token.post.js.
    public: {
      googleClientId: process.env.NUXT_PUBLIC_GOOGLE_CLIENT_ID,
      supabaseUrl: process.env.NUXT_PUBLIC_SUPABASE_URL,
      supabaseKey: process.env.NUXT_PUBLIC_SUPABASE_KEY,
    },
  },

  app: {
    head: {
      link: [{ rel: "preload", as: "image", href: "/favicon.png" }],
    },
  },

  imports: {
    imports: [
      {
        from: "tailwind-variants",
        name: "tv",
      },
      {
        from: "tailwind-variants",
        name: "VariantProps",
        type: true,
      },
    ],
  },

  colorMode: {
    storageKey: "Final_Project-color-mode",
    classSuffix: "",
  },

  icon: {
    clientBundle: {
      scan: true,
      sizeLimitKb: 0,
    },

    mode: "svg",
    class: "shrink-0",
    fetchTimeout: 2000,
    serverBundle: "local",
  },
  experimental: {
    componentIslands: true,
  },
  vite: {
    plugins: [tailwindcss()],
  },
});

// const runtimeConfig = useRuntimeConfig()
