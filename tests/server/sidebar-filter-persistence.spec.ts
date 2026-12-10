import { test, expect, type Page } from "@playwright/test";
import { DEFAULT_AGENT_MODELS } from "../../lib/agentModels";

const RUNNER_1_ID = "runner-filter-1";
const RUNNER_2_ID = "runner-filter-2";
const PROJECT_1_ID = "project-filter-1";
const PROJECT_2_ID = "project-filter-2";

const now = new Date().toISOString();

const runners = [
  {
    id: RUNNER_1_ID,
    name: "Filter Runner One",
    connected: true,
    hostname: "one.local",
    os: "linux",
    arch: "amd64",
    agents: ["codex"],
  },
  {
    id: RUNNER_2_ID,
    name: "Filter Runner Two",
    connected: true,
    hostname: "two.local",
    os: "linux",
    arch: "amd64",
    agents: ["codex"],
  },
];

const projects = [
  {
    id: PROJECT_1_ID,
    repoPath: "/tmp/sidebar-filter-project-one",
    runnerId: RUNNER_1_ID,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: PROJECT_2_ID,
    repoPath: "/tmp/sidebar-filter-project-two",
    runnerId: RUNNER_2_ID,
    createdAt: now,
    updatedAt: now,
  },
];

const sessions = [
  {
    id: "sidebar-filter-session-1",
    name: "Session on runner one",
    status: "idle",
    agentType: "codex",
    repoPath: projects[0].repoPath,
    projectId: PROJECT_1_ID,
    runnerId: RUNNER_1_ID,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "sidebar-filter-session-2",
    name: "Session on runner two",
    status: "idle",
    agentType: "codex",
    repoPath: projects[1].repoPath,
    projectId: PROJECT_2_ID,
    runnerId: RUNNER_2_ID,
    createdAt: now,
    updatedAt: now,
  },
];

const archivedSessions = [
  {
    id: "archived-session-1",
    name: "Archived session on runner one",
    status: "idle",
    agentType: "codex",
    repoPath: projects[0].repoPath,
    projectId: PROJECT_1_ID,
    runnerId: RUNNER_1_ID,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: "archived-session-2",
    name: "Archived session on runner two",
    status: "idle",
    agentType: "codex",
    repoPath: projects[1].repoPath,
    projectId: PROJECT_2_ID,
    runnerId: RUNNER_2_ID,
    createdAt: now,
    updatedAt: now,
  },
];

async function mockApiRoutes(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem("arondo_token", "test-token-123456"),
  );

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;

    if (pathname === "/api/auth/verify") {
      return route.fulfill({ json: { valid: true, role: "admin" } });
    }
    if (pathname === "/api/settings") {
      return route.fulfill({ json: { agentModels: DEFAULT_AGENT_MODELS } });
    }
    if (pathname === "/api/runners") {
      return route.fulfill({ json: runners });
    }
    if (pathname === "/api/projects") {
      return route.fulfill({ json: projects });
    }
    if (pathname === "/api/sessions") {
      return route.fulfill({ json: sessions });
    }
    if (pathname === "/api/sessions/search") {
      return route.fulfill({ json: { sessionIds: [] } });
    }
    if (pathname === "/api/sessions/archived") {
      return route.fulfill({ json: archivedSessions });
    }
    if (pathname === "/api/sessions/archived/exists") {
      return route.fulfill({ json: { exists: true } });
    }
    if (
      pathname === "/api/tasks" ||
      pathname === "/api/messages" ||
      pathname === "/api/agent-commands" ||
      pathname === "/api/agents/info"
    ) {
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: {} });
  });
}

test.use({ viewport: { width: 390, height: 844 } });

test("sidebar runner and project filters survive a round trip through Admin Settings", async ({
  page,
}) => {
  await mockApiRoutes(page);

  await page.goto("/");

  const runnerSelect = page.locator("#sidebar-runner-filter");
  const projectSelect = page.locator("#sidebar-project-filter");

  await page.locator("#menu-btn").click();
  await expect(runnerSelect).toBeVisible();
  await expect(runnerSelect.locator("option")).toHaveCount(3);

  await runnerSelect.selectOption(RUNNER_1_ID);
  await expect(page).toHaveURL(new RegExp(`runner=${RUNNER_1_ID}`));

  await expect(projectSelect.locator("option")).toHaveCount(2);
  await projectSelect.selectOption(PROJECT_1_ID);
  await expect(page).toHaveURL(new RegExp(`project=${PROJECT_1_ID}`));

  await page.locator("#sidebar-more-menu-btn").click();
  await page.locator("#menu-admin-settings").click();
  await expect(page).toHaveURL("/admin/settings");
  await expect(
    page.getByRole("heading", { name: "Admin Settings", level: 1 }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Back to dashboard" }).click();
  await expect(page).toHaveURL("/");

  await page.locator("#menu-btn").click();
  await expect(runnerSelect).toBeVisible();

  await expect(runnerSelect).toHaveValue(RUNNER_1_ID);
  await expect(projectSelect).toHaveValue(PROJECT_1_ID);
  await expect(page.locator('[id^="session-item-"]')).toHaveCount(1);
  await expect(page.locator("#session-item-sidebar-filter-session-1")).toBeVisible();
});

async function openSidebar(page: Page) {
  await page.locator("#menu-btn").click();
  await expect(page.locator("#sidebar-runner-filter")).toBeVisible();
}

async function openArchivedSessions(page: Page) {
  await page.locator("#sidebar-more-menu-btn").click();
  await page.locator("#menu-archived-sessions").click();
  await expect(page.locator("#close-archived-sessions-btn")).toBeVisible();
}

test("active filters survive opening and closing archived sessions", async ({
  page,
}) => {
  await mockApiRoutes(page);
  await page.goto("/");
  await openSidebar(page);

  const runnerSelect = page.locator("#sidebar-runner-filter");
  const projectSelect = page.locator("#sidebar-project-filter");

  await expect(runnerSelect.locator("option")).toHaveCount(3);
  await runnerSelect.selectOption(RUNNER_1_ID);
  await expect(projectSelect.locator("option")).toHaveCount(2);
  await projectSelect.selectOption(PROJECT_1_ID);
  await expect(page.locator('[id^="session-item-"]')).toHaveCount(1);

  await openArchivedSessions(page);
  await page.locator("#close-archived-sessions-btn").click();
  await expect(page.locator("#close-archived-sessions-btn")).toHaveCount(0);

  await expect(runnerSelect).toHaveValue(RUNNER_1_ID);
  await expect(projectSelect).toHaveValue(PROJECT_1_ID);
  await expect(page.locator("#session-item-sidebar-filter-session-1")).toBeVisible();
});

test("archived filters are independent from active filters", async ({ page }) => {
  await mockApiRoutes(page);
  await page.goto("/");
  await openSidebar(page);

  const runnerSelect = page.locator("#sidebar-runner-filter");
  const projectSelect = page.locator("#sidebar-project-filter");

  await expect(runnerSelect.locator("option")).toHaveCount(3);
  await runnerSelect.selectOption(RUNNER_1_ID);
  await expect(projectSelect.locator("option")).toHaveCount(2);
  await projectSelect.selectOption(PROJECT_1_ID);
  await expect(page.locator('[id^="session-item-"]')).toHaveCount(1);

  await openArchivedSessions(page);

  // Entering the archived view must not inherit the active filter.
  await expect(runnerSelect).toHaveValue("");
  await expect(projectSelect).toHaveValue("");
  await expect(page.locator('[id^="archived-session-item-"]')).toHaveCount(2);

  await runnerSelect.selectOption(RUNNER_2_ID);
  await projectSelect.selectOption(PROJECT_2_ID);
  await expect(page.locator('[id^="archived-session-item-"]')).toHaveCount(1);
  await expect(page.locator("#archived-session-item-archived-session-2")).toBeVisible();

  await page.locator("#close-archived-sessions-btn").click();
  await expect(page.locator("#close-archived-sessions-btn")).toHaveCount(0);

  // Closing the archived view restores the untouched active filter.
  await expect(runnerSelect).toHaveValue(RUNNER_1_ID);
  await expect(projectSelect).toHaveValue(PROJECT_1_ID);
  await expect(page.locator("#session-item-sidebar-filter-session-1")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`runner=${RUNNER_1_ID}`));

  // Reopening the archived view keeps its own filter.
  await openArchivedSessions(page);
  await expect(runnerSelect).toHaveValue(RUNNER_2_ID);
  await expect(projectSelect).toHaveValue(PROJECT_2_ID);
  await expect(page.locator('[id^="archived-session-item-"]')).toHaveCount(1);
  await expect(page.locator("#archived-session-item-archived-session-2")).toBeVisible();
});
