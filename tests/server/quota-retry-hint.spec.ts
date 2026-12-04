import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_AGENT_MODELS } from '../../lib/agentModels';
import type { Message, Session } from '../../types/home';

test.use({ actionTimeout: 10_000, trace: 'retain-on-failure' });

async function mockQuotaRetrySession(page: Page) {
  const now = new Date().toISOString();
  let session: Session = {
    id: 'quota-retry-session',
    name: 'Quota retry session',
    agentType: 'auto',
    status: 'needs_attention',
    errorMessage: 'Claude session limit hit',
    runnerId: 'quota-retry-runner',
    repoPath: '/tmp/quota-retry-test',
    createdAt: now,
    updatedAt: now,
    pendingTodoMessageIds: ['quota-retry-todo'],
  };
  const messages: Message[] = [
    {
      id: 'quota-retry-user',
      sessionId: session.id,
      role: 'user',
      content: 'Fix the failing tests',
      createdAt: now,
    },
    {
      id: 'quota-retry-run',
      sessionId: session.id,
      role: 'system',
      type: 'agent-run',
      content: 'Executing command...',
      resolvedAgentType: 'claude',
      createdAt: now,
    },
    {
      id: 'quota-retry-return',
      sessionId: session.id,
      role: 'system',
      type: 'agent-return',
      parentId: 'quota-retry-run',
      content: '⚠️ Claude session limit hit',
      createdAt: now,
    },
    {
      id: 'quota-retry-todo',
      sessionId: session.id,
      role: 'user',
      type: 'user-todo',
      todoStatus: 'pending',
      todoTrigger: {
        kind: 'at',
        timestamp: Date.now() + 60 * 60 * 1000,
        reason: 'quotaRetry',
        agentType: 'claude',
      },
      content: 'Fix the failing tests',
      createdAt: now,
    },
  ];
  const writes: Array<{ agentType: string; model: string }> = [];

  await page.addInitScript(() => localStorage.setItem('arondo_token', 'test-token-123456'));
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/settings') return route.fulfill({ json: { agentModels: DEFAULT_AGENT_MODELS } });
    if (pathname === '/api/runners') return route.fulfill({
      json: [{
        id: 'quota-retry-runner',
        name: 'Quota Retry Runner',
        connected: true,
        hostname: 'localhost',
        os: 'linux',
        arch: 'amd64',
        agents: ['agy', 'claude', 'codex', 'opencode', 'pi'],
      }],
    });
    if (pathname === '/api/sessions') return route.fulfill({ json: [session] });
    if (pathname === '/api/messages') return route.fulfill({ json: messages });
    if (pathname === `/api/sessions/${session.id}`) {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        writes.push(patch);
        session = { ...session, ...patch };
      }
      return route.fulfill({ json: session });
    }
    if (pathname === '/api/agents/info') return route.fulfill({ json: {} });
    if (pathname.endsWith('/path-status')) return route.fulfill({ json: { exists: true } });
    if (['/api/projects', '/api/tasks', '/api/agent-commands', '/api/sessions/archived'].includes(pathname)) {
      return route.fulfill({ json: [] });
    }
    if (pathname === '/api/sessions/archived/exists') return route.fulfill({ json: { exists: false } });
    return route.continue();
  });

  await page.goto(`/session/${session.id}`);
  return writes;
}

test('quota retry todo shows a hint and can switch agent/model', async ({ page }) => {
  const writes = await mockQuotaRetrySession(page);
  const hint = page.locator('.user-todo-quota-hint');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('Claude Code quota is exhausted');
  await expect(hint).toContainText('Auto will re-select an agent when the retry runs');

  await hint.getByRole('button', { name: 'Switch agent / model' }).click();
  const menu = page.locator('.session-agent-switch-menu');
  await expect(menu).toBeVisible();
  await menu.getByRole('button').filter({ has: page.getByText('Codex', { exact: true }) }).click();

  const dialog = page.getByRole('dialog', { name: 'Codex models' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Default', exact: true }).click();

  await expect.poll(() => writes.at(-1)).toEqual({ agentType: 'codex', model: '' });
  await expect(hint).toContainText('This retry will use Codex');
});

async function mockManualOpencodeFreeSession(page: Page, usedFreeModelsFirst = false) {
  const now = new Date().toISOString();
  let session: Session = {
    id: `manual-opencode-free-${usedFreeModelsFirst ? 'ff' : 'manual'}`,
    name: 'OpenCode Free Session',
    agentType: 'opencode',
    model: 'opencode/big-pickle',
    status: 'needs_attention',
    errorMessage: 'Agent quota exhausted — quota limit reached',
    runnerId: 'quota-retry-runner',
    repoPath: '/tmp/quota-retry-test',
    createdAt: now,
    updatedAt: now,
  };
  const messages: Message[] = [
    {
      id: 'manual-free-user',
      sessionId: session.id,
      role: 'user',
      content: 'Fix the failing tests',
      createdAt: now,
    },
    {
      id: 'manual-free-run',
      sessionId: session.id,
      role: 'system',
      type: 'agent-run',
      content: 'Executing command...',
      resolvedAgentType: 'opencode',
      resolvedModel: 'opencode/big-pickle',
      ...(usedFreeModelsFirst ? { usedFreeModelsFirst: true } : {}),
      createdAt: now,
    },
    {
      id: 'manual-free-return',
      sessionId: session.id,
      role: 'system',
      type: 'agent-return',
      parentId: 'manual-free-run',
      failureKind: 'quota_exhausted',
      content: '⚠️ Agent quota exhausted — quota limit reached',
      createdAt: now,
    },
  ];
  const writes: Array<{ agentType: string; model: string }> = [];
  const reruns: Array<{ messageId: string; useSessionAgent?: boolean }> = [];

  await page.addInitScript(() => localStorage.setItem('arondo_token', 'test-token-123456'));
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/settings') return route.fulfill({ json: { agentModels: DEFAULT_AGENT_MODELS } });
    if (pathname === '/api/runners') return route.fulfill({
      json: [{
        id: 'quota-retry-runner',
        name: 'Quota Retry Runner',
        connected: true,
        hostname: 'localhost',
        os: 'linux',
        arch: 'amd64',
        agents: ['agy', 'claude', 'codex', 'opencode', 'pi'],
      }],
    });
    if (pathname === '/api/sessions') return route.fulfill({ json: [session] });
    if (pathname === '/api/messages') return route.fulfill({ json: messages });
    if (pathname === `/api/sessions/${session.id}`) {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        writes.push(patch);
        session = { ...session, ...patch };
      }
      return route.fulfill({ json: session });
    }
    if (pathname === `/api/sessions/${session.id}/rerun-agent`) {
      reruns.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    if (pathname === `/api/sessions/${session.id}/log`) return route.fulfill({ json: { log: '' } });
    if (pathname === `/api/sessions/${session.id}/html`) return route.fulfill({ json: { html: null } });
    if (pathname === '/api/agents/info') return route.fulfill({ json: {} });
    if (pathname.endsWith('/path-status')) return route.fulfill({ json: { exists: true } });
    if (['/api/projects', '/api/tasks', '/api/agent-commands', '/api/sessions/archived'].includes(pathname)) {
      return route.fulfill({ json: [] });
    }
    if (pathname === '/api/sessions/archived/exists') return route.fulfill({ json: { exists: false } });
    return route.continue();
  });

  await page.goto(`/session/${session.id}`);
  return { writes, reruns };
}

test('manual OpenCode free model quota exhaustion shows switch hint and retry button after switching', async ({ page }) => {
  const { writes, reruns } = await mockManualOpencodeFreeSession(page, false);
  const hint = page.locator('.user-todo-quota-hint');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('OpenCode free model daily quota is exhausted');

  await hint.getByRole('button', { name: 'Switch agent / model' }).click();
  const menu = page.locator('.session-agent-switch-menu');
  await expect(menu).toBeVisible();
  await menu.getByRole('button').filter({ has: page.getByText('Codex', { exact: true }) }).click();

  const dialog = page.getByRole('dialog', { name: 'Codex models' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Default', exact: true }).click();

  await expect.poll(() => writes.at(-1)).toEqual({ agentType: 'codex', model: '' });
  await expect(hint).toContainText('This session will now use Codex');

  await hint.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => reruns.at(-1)).toEqual({
    messageId: 'manual-free-run',
    useSessionAgent: true,
  });
});

test('Free First OpenCode failure card does not show model switch hint', async ({ page }) => {
  await mockManualOpencodeFreeSession(page, true);
  await expect(page.locator('.exec-card-error')).toBeVisible();
  await expect(page.locator('.user-todo-quota-hint')).toHaveCount(0);
});
