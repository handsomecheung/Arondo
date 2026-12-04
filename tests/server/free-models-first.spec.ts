import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import path from 'path';
import { getFreeOpencodeModelOptions, selectFreeOpencodeAgent } from '../../lib/autoagent';
import { getDefaultAgentModels, getOpencodeModelGroups } from '../../lib/agentModels';
import { resolveAgentType } from '../../lib/agents';

const quotaPath = path.join(process.env.ARONDO_CONFIG_DIR!, 'autoagent', 'agent', 'quota.json');

async function writeQuota(quota: object) {
  await fs.mkdir(path.dirname(quotaPath), { recursive: true });
  await fs.writeFile(quotaPath, JSON.stringify(quota));
}

test.afterEach(async () => {
  await fs.rm(quotaPath, { force: true });
});

test('without a Go plan, only opencode/ free models are eligible', () => {
  const options = getFreeOpencodeModelOptions(getDefaultAgentModels(), false);
  expect(options.length).toBeGreaterThan(0);
  expect(options.every((option) => option.model?.startsWith('opencode/'))).toBe(true);
  expect(options[0].model).toBe('opencode/big-pickle');
});

test('contributor models stay commented out even with a Go plan', () => {
  const config = getDefaultAgentModels();
  expect(config.opencode?.freeModels?.some(
    (line) => line.includes('# opencode-go/iceman-contributor-free')
      && line.includes('Allow paid endpoints that train on request data'),
  )).toBe(true);
  expect(config.opencode?.freeModels?.some(
    (line) => line.includes('# opencode-go/beam-contributor')
      && line.includes('Allow paid endpoints that train on request data'),
  )).toBe(true);
  const free = getFreeOpencodeModelOptions(config, true);
  expect(free.some((option) => option.model?.includes('contributor'))).toBe(false);
  expect(free[0].model).toBe('opencode/big-pickle');

  const adminFreeGroup = getOpencodeModelGroups(config.opencode)[1].models;
  expect(adminFreeGroup).toContain('# opencode-go/iceman-contributor-free # Requires enabling "Allow paid endpoints that train on request data"');
  expect(adminFreeGroup).toContain('# opencode-go/beam-contributor # Requires enabling "Allow paid endpoints that train on request data"');
});

test('Admin Settings keeps restricted comments visible for existing free model lists', () => {
  const adminFreeGroup = getOpencodeModelGroups({
    freeModels: ['opencode/big-pickle'],
    availableModels: [],
  })[1].models;
  expect(adminFreeGroup).toContain('opencode/big-pickle');
  expect(adminFreeGroup).toContain('# opencode-go/iceman-contributor-free # Requires enabling "Allow paid endpoints that train on request data"');
  expect(adminFreeGroup).toContain('# opencode-go/beam-contributor # Requires enabling "Allow paid endpoints that train on request data"');

  const enabled = getOpencodeModelGroups({
    freeModels: ['opencode-go/iceman-contributor-free'],
    availableModels: [],
  })[1].models;
  expect(enabled).toContain('opencode-go/iceman-contributor-free');
  expect(enabled.some((line) => line.startsWith('# opencode-go/iceman-contributor-free'))).toBe(false);
});

test('selects a free OpenCode model when opencode is installed', async () => {
  const selected = await selectFreeOpencodeAgent(['opencode'], getDefaultAgentModels(), null);
  expect(selected).toMatchObject({ agentType: 'opencode', model: 'opencode/big-pickle' });
  expect(selected?.modelOptions?.every((option) => option.model?.startsWith('opencode/'))).toBe(true);
});

test('falls back to built-in free models when the configured list is empty and ignores Auto exclusions', async () => {
  const config = getDefaultAgentModels();
  config.opencode = { freeModels: [], availableModels: [] };
  config.autoAgentExcluded = ['opencode'];
  const selected = await selectFreeOpencodeAgent(['opencode'], config, null);
  expect(selected).toMatchObject({ agentType: 'opencode', model: 'opencode/big-pickle' });
});

test('keeps restricted contributor models out when the runner reports a Go plan', async () => {
  await writeQuota({
    opencode_org_free_Go: {
      Type: 'opencode',
      Account: 'org_free',
      Plan: 'Go',
      FiveHourRemain: 0.8,
      WeeklyRemain: 0.7,
      MonthlyRemain: 0.6,
    },
  });
  const selected = await selectFreeOpencodeAgent(
    ['opencode'],
    getDefaultAgentModels(),
    { Account: 'org_free', Plan: 'Go' },
  );
  expect(selected).toMatchObject({ agentType: 'opencode', model: 'opencode/big-pickle' });
  expect(selected?.modelOptions?.some((option) => option.model?.includes('contributor'))).toBe(false);
});

test('Auto Mode uses free models first and falls back when opencode is missing', async () => {
  await expect(resolveAgentType('auto', ['opencode', 'claude'], {
    freeModelsFirst: true,
    opencodeQuotaRef: null,
  })).resolves.toMatchObject({
    agentType: 'opencode',
    model: 'opencode/big-pickle',
    usedFreeModelsFirst: true,
  });

  const fallback = await resolveAgentType('auto', ['codex'], { freeModelsFirst: true });
  expect(fallback?.agentType).toBe('codex');
  expect(fallback?.usedFreeModelsFirst).toBeUndefined();
});

test('free models first does not override an explicitly selected non-auto agent', async () => {
  await expect(resolveAgentType('claude', ['claude', 'opencode'], {
    freeModelsFirst: true,
  })).resolves.toMatchObject({ agentType: 'claude' });
});

test('an explicit OpenCode selection also uses free models first', async () => {
  await expect(resolveAgentType('opencode', ['opencode'], {
    freeModelsFirst: true,
    opencodeQuotaRef: null,
  })).resolves.toMatchObject({
    agentType: 'opencode',
    model: 'opencode/big-pickle',
    usedFreeModelsFirst: true,
  });
});

test('Free First quota exhaustion automatically retries using normal agent selection without user prompt hint', async () => {
  const { createSession, addMessage, appendSessionLog, deleteSession, getMessages, getSession } = await import('../../lib/store');
  const { runnerManager } = await import('../../lib/runner-manager');

  const originalKey = process.env.TYPESAFE_API_KEY;
  const originalUrl = process.env.TYPESAFE_API_URL;
  const originalFetch = global.fetch;
  const origResolveRunnerId = runnerManager.resolveRunnerId.bind(runnerManager);
  const origGetRunner = runnerManager.getRunner.bind(runnerManager);
  const origSendRequest = runnerManager.sendRequest.bind(runnerManager);

  process.env.TYPESAFE_API_KEY = 'test-jev-key';
  process.env.TYPESAFE_API_URL = 'https://jev.test/systemone';
  global.fetch = (async () => new Response(JSON.stringify({
    answers: { failure_kind: { choice: 'quota_exhausted', confidence: 1 } },
  }), { status: 200 })) as typeof fetch;

  const sentRequests: Array<{ method: string; payload: any }> = [];
  runnerManager.resolveRunnerId = (() => 'mock-runner-ff') as any;
  runnerManager.getRunner = (() => ({
    id: 'mock-runner-ff',
    info: {
      id: 'mock-runner-ff',
      connected: true,
      agents: ['opencode', 'codex'],
      quotaAgents: [],
    },
  })) as any;
  runnerManager.sendRequest = (async (_runnerId: string, method: string, payload: any) => {
    sentRequests.push({ method, payload });
    return {};
  }) as any;

  const session = await createSession({
    status: 'running',
    repoPath: '/tmp/free-first-fallback',
    runnerId: 'mock-runner-ff',
    agentType: 'auto',
    freeModelsFirst: true,
    autoLockedAgentType: 'opencode',
    autoLockedAgentModel: 'opencode/big-pickle',
  }, { automation: true });

  try {
    await addMessage({
      sessionId: session.id,
      role: 'user',
      type: 'chat-user',
      content: 'Implement feature X',
      prompt: 'Implement feature X',
    });
    const run1 = await addMessage({
      sessionId: session.id,
      role: 'system',
      type: 'agent-run',
      content: 'opencode run --model "opencode/big-pickle"',
      resolvedAgentType: 'opencode',
      resolvedModel: 'opencode/big-pickle',
      usedFreeModelsFirst: true,
      prompt: 'Implement feature X',
    });
    await appendSessionLog(
      session.id,
      run1.id,
      'agent',
      'Free usage limit reached. Subscribe to OpenCode Go to keep going',
      true,
      undefined,
      'stderr',
    );

    await (runnerManager as any).handleAgentExit({
      sessionId: session.id,
      messageId: run1.id,
      runnerId: 'mock-runner-ff',
      taskId: 'free-first-task-1',
      createdAt: Date.now(),
      type: 'agent',
      agentType: 'opencode',
      usedFreeModelsFirst: true,
      prompt: 'Implement feature X',
    }, 1);

    const updatedSession = await getSession(session.id);
    expect(updatedSession?.status).toBe('running');
    expect(updatedSession?.freeModelsFirst).toBeUndefined();
    expect(updatedSession?.autoLockedAgentType).toBe('codex');

    const messages = await getMessages(session.id);
    const runMsgs = messages.filter((m) => m.type === 'agent-run');
    expect(runMsgs).toHaveLength(2);
    expect(runMsgs[1].resolvedAgentType).toBe('codex');
    expect(runMsgs[1].usedFreeModelsFirst).toBeUndefined();

    const returnMsgs = messages.filter((m) => m.type === 'agent-return');
    expect(returnMsgs).toHaveLength(1);
    expect(returnMsgs[0].parentId).toBe(run1.id);
    expect(returnMsgs[0].content).toContain('retrying with normal agent/model selection');

    expect(sentRequests.some((req) => req.method === 'exec.agent' && req.payload.agentType === 'codex')).toBe(true);
  } finally {
    runnerManager.resolveRunnerId = origResolveRunnerId;
    runnerManager.getRunner = origGetRunner;
    runnerManager.sendRequest = origSendRequest;
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = originalKey;
    if (originalUrl === undefined) delete process.env.TYPESAFE_API_URL;
    else process.env.TYPESAFE_API_URL = originalUrl;
    await deleteSession(session.id);
  }
});
