import { defineNuxtRouteMiddleware, navigateTo } from "nuxt/app";

export default defineNuxtRouteMiddleware(async () => {
  const { role, getUser } = useAuth();

  await getUser();

  // Ordinary student accounts retain their existing access.
  if (role.value === "user") {
    return;
  }

  if (role.value === "admin") {
    const requestFetch = useRequestFetch();

    // A separately validated Canvas Feedback test session may access
    // the student feedback page without starting Student View.
    try {
      const testStatus = await requestFetch(
        "/api/admin/canvas-feedback-test/status",
      );

      if (testStatus?.active === true) {
        return;
      }
    } catch {
      // Continue to the normal Student View check.
    }

    // Preserve the existing administrator Student View behaviour.
    try {
      const studentViewStatus = await requestFetch(
        "/api/admin/student-view/status",
      );

      if (studentViewStatus?.active === true) {
        return;
      }
    } catch {
      // Fail closed when neither session can be validated.
    }

    return navigateTo("/admin/dashboard");
  }

  if (role.value === "faculty") {
    return navigateTo("/faculty/dashboard");
  }

  if (role.value === "examiner") {
    return navigateTo("/examiner/dashboard");
  }

  return navigateTo("/");
});
