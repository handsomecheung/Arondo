import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import { setupRunner, teardownRunner, waitForSessionNotRunning, waitForRunMessages } from '../resume.helper';
import { isQuotaAvailable, selectAgent } from '../../../../lib/autoagent';
import { resolveAgentType } from '../../../../lib/agents';
import { getDefaultAgentModels } from '../../../../lib/agentModels';
import { appendAutoagentLog } from '../../../../lib/store';

const CONFIG_DIR_RUNTIME = process.env.ARONDO_CONFIG_DIR || path.join(os.tmpdir(), 'arondo-test-config');
const AGENTS_SESSION_MAP_FILE = path.join(CONFIG_DIR_RUNTIME, 'agent-sessions.json');

/** Wait until agent-sessions.json contains an agy mapping for sessionId. */
async function waitForAgySessionMapped(sessionId: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await fs.readFile(AGENTS_SESSION_MAP_FILE, 'utf-8');
      const map = JSON.parse(raw);
      if (map.agy?.[sessionId]) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for agy session mapping for ${sessionId}`);
}

test.describe('Automode Session Resume and Handoff Tests', () => {
  const CONFIG_DIR = process.env.ARONDO_CONFIG_DIR || path.join(os.tmpdir(), 'arondo-test-config');
  const quotaPath = path.join(CONFIG_DIR, 'autoagent', 'agent', 'quota.json');

  test.beforeEach(async ({ request }) => {
    await fs.mkdir(path.dirname(quotaPath), { recursive: true }).catch(() => {});
    const response = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { agentModels: getDefaultAgentModels() },
    });
    expect(response.status()).toBe(200);
  });

  test.afterEach(async () => {
    await fs.rm(quotaPath, { force: true }).catch(() => {});
  });

  test('logs empty, single-choice, unknown-quota, and API-key fallback decisions', async () => {
    await fs.writeFile(quotaPath, JSON.stringify({}));
    for (const binaries of [[], ['codex'], ['agy']]) {
      const logs: string[] = [];
      await selectAgent(binaries, (text) => { logs.push(text); });
      expect(logs.join('')).toContain('# autoagent');
      expect(logs.join('')).toContain('## Input');
      expect(logs.join('')).toContain('## Quota selection');
    }
    await fs.writeFile(quotaPath, JSON.stringify({
      codex: { Type: 'codex', IsAPIKey: true },
      claude: { Type: 'claude', IsAPIKey: true },
    }));
    const logs: string[] = [];
    await selectAgent(['codex', 'claude'], (text) => { logs.push(text); });
    expect(logs.join('')).toContain('Falling back to API Key choices');
  });

  test('treats omitted quota metrics as unknown and prefers known subscription quotas', async () => {
    const quota = {
      agy: { Type: 'antigravity' },
      claude: { Type: 'claude' },
      codex: { Type: 'codex' },
    };
    for (const binaries of [['agy'], ['claude', 'codex'], ['agy', 'claude', 'codex']]) {
      await fs.writeFile(quotaPath, JSON.stringify(quota));
      const logs: string[] = [];
      await expect(selectAgent(binaries, (text) => { logs.push(text); })).resolves.toMatchObject({
        agentType: binaries[0] === 'agy' ? 'antigravity' : 'claude',
      });
      expect(logs.join('')).toContain('Falling back to unknown choices');
      expect(logs.join('')).not.toContain('Step 2 Scoring');
    }

    await fs.writeFile(quotaPath, JSON.stringify({
      ...quota,
      codex: { Type: 'codex', WeeklyRemain: 0.5 },
    }));
    const logs: string[] = [];
    await expect(selectAgent(['agy', 'claude', 'codex'], (text) => { logs.push(text); })).resolves.toMatchObject({
      agentType: 'codex',
    });
    expect(logs.join('')).toContain('Final Candidate Order: [D, A, B, C]');
    expect(logs.join('')).toContain('WeekRemain=0.500, WeekTimeRemain=0.000');
  });

  test('persists quota ranking and locked agy group overrides in the autoagent log', async () => {
    const updatedAt = Math.floor(Date.now() / 1000);
    await fs.writeFile(quotaPath, JSON.stringify({
      agy: {
        Type: 'antigravity',
        GeminiHourRemain: 0.8, GeminiWeeklyRemain: 0.9, GeminiWeeklyResetsAt: null,
        OtherHourRemain: 0.1, OtherWeeklyRemain: 0.1, OtherWeeklyResetsAt: null,
        updatedAt,
      },
    }));
    const sessionId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    try {
      const resolved = await resolveAgentType('auto', ['agy'], {
        autoagentLog: (text) => appendAutoagentLog(sessionId, messageId, text),
        lockedAgent: { agentType: 'antigravity', agyQuotaGroup: 'other' },
      });
      expect(resolved?.agyQuotaGroup).toBe('other');
      const log = await fs.readFile(path.join(CONFIG_DIR, 'sessions', sessionId, 'logs', `${messageId}.autoagent.log`), 'utf-8');
      expect(log).toContain(`"updatedAt": ${updatedAt}`);
      expect(log).toContain('"latestEntryByType"');
      expect(log).toContain('Low quota choices (<0.15) = [B]');
      expect(log).toContain('Step 2 Scoring: Choice A');
      expect(log).toContain('Final Candidate Order: [A, B]');
      expect(log).toContain('"source": "lockedAgent"');
      expect(log).toContain('"agyQuotaGroup": "other"');
      expect(log).toContain('## Result');
    } finally {
      await fs.rm(path.join(CONFIG_DIR, 'sessions', sessionId), { recursive: true, force: true });
    }
  });

  test('selects codex when Claude and agy quotas are unknown', async () => {
    await fs.writeFile(quotaPath, JSON.stringify({
      "antigravity_arondo@gmail.com_Google AI Pro": {
        "Type": "antigravity",
        "Account": "arondo@gmail.com",
        "Plan": "Google AI Pro",
        "DefaultModel": "",
        "GeminiWeeklyRemain": null,
        "GeminiWeeklyResetsAt": null,
        "GeminiHourRemain": null,
        "GeminiHourResetsAt": null,
        "OtherWeeklyRemain": null,
        "OtherWeeklyResetsAt": null,
        "OtherHourRemain": null,
        "OtherHourResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
      "claude_arondo@gmail.com_Claude Pro account": {
        "Type": "claude",
        "Account": "arondo@gmail.com",
        "Plan": "Claude Pro account",
        "DefaultModel": "",
        "HourRemain": null,
        "HourResetAt": null,
        "WeekRemain": null,
        "WeekResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
      "codex_arondo@gmail.com_Plus": {
        "Type": "codex",
        "Account": "arondo@gmail.com",
        "Plan": "Plus",
        "DefaultModel": "gpt-6-sol",
        "WeeklyRemain": 0.5,
        "WeeklyResetAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
    }, null, 2), 'utf-8');

    await expect(selectAgent(['agy', 'claude', 'codex'])).resolves.toMatchObject({
      agentType: 'codex',
      model: 'gpt-6.2-sol',
    });
  });

  test('deprioritizes Codex when its 5-hour quota is low', async () => {
    await fs.writeFile(quotaPath, JSON.stringify({
      "claude_arondo@gmail.com_Claude Pro account": {
        "Type": "claude",
        "Account": "arondo@gmail.com",
        "Plan": "Claude Pro account",
        "DefaultModel": "claude-sonnet-4-6",
        "HourRemain": 0.9,
        "HourResetAt": null,
        "WeekRemain": 0.1,
        "WeekResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
      "codex_arondo@gmail.com_Plus": {
        "Type": "codex",
        "Account": "arondo@gmail.com",
        "Plan": "Plus",
        "DefaultModel": "gpt-6-sol",
        "FiveHourRemain": 0.1,
        "FiveHourResetAt": null,
        "WeeklyRemain": 0.9,
        "WeeklyResetAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
    }, null, 2), 'utf-8');

    await expect(selectAgent(['claude', 'codex'])).resolves.toMatchObject({
      agentType: 'claude',
    });
  });

  test('selects codex when its hour quota is plentiful, but avoids codex when hour quota is exhausted', async () => {
    const baseQuota = {
      "claude_arondo@gmail.com_Claude Pro account": {
        "Type": "claude",
        "Account": "arondo@gmail.com",
        "Plan": "Claude Pro account",
        "DefaultModel": "claude-sonnet-4-6",
        "HourRemain": 0.8,
        "HourResetAt": null,
        "WeekRemain": 0.2,
        "WeekResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
      "codex_arondo@gmail.com_Plus": {
        "Type": "codex",
        "Account": "arondo@gmail.com",
        "Plan": "Plus",
        "DefaultModel": "gpt-6-sol",
        "FiveHourRemain": 1.0,
        "FiveHourResetAt": null,
        "WeeklyRemain": 1.0,
        "WeeklyResetAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
    };

    // 1. When Codex hour quota is plentiful, Auto Mode definitely selects Codex
    await fs.writeFile(quotaPath, JSON.stringify(baseQuota, null, 2), 'utf-8');
    const selectedWhenPlentiful = await selectAgent(['claude', 'codex']);
    expect(selectedWhenPlentiful?.agentType).toBe('codex');

    // 2. The ONLY change is that Codex hour quota is exhausted (0)
    const quotaWithCodexHourExhausted = {
      ...baseQuota,
      "codex_arondo@gmail.com_Plus": {
        ...baseQuota["codex_arondo@gmail.com_Plus"],
        "FiveHourRemain": 0,
      },
    };
    await fs.writeFile(quotaPath, JSON.stringify(quotaWithCodexHourExhausted, null, 2), 'utf-8');
    const selectedWhenExhausted = await selectAgent(['claude', 'codex']);
    expect(selectedWhenExhausted?.agentType).not.toBe('codex');
    expect(selectedWhenExhausted?.agentType).toBe('claude');
  });

  test('prefers unknown Codex quota over Claude and agy API Key billing', async () => {
    await fs.writeFile(quotaPath, JSON.stringify({
      "antigravity_arondo@gmail.com_API Usage Billing": {
        "Type": "antigravity",
        "Account": "arondo@gmail.com",
        "Plan": "API Usage Billing",
        "IsAPIKey": true,
        "DefaultModel": "",
        "GeminiWeeklyRemain": null,
        "GeminiWeeklyResetsAt": null,
        "GeminiHourRemain": null,
        "GeminiHourResetsAt": null,
        "OtherWeeklyRemain": null,
        "OtherWeeklyResetsAt": null,
        "OtherHourRemain": null,
        "OtherHourResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
      "claude_arondo@gmail.com_API Usage Billing": {
        "Type": "claude",
        "Account": "arondo@gmail.com",
        "Plan": "API Usage Billing",
        "IsAPIKey": true,
        "DefaultModel": "",
        "HourRemain": null,
        "HourResetAt": null,
        "WeekRemain": null,
        "WeekResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
      "codex_arondo@gmail.com_Plus": {
        "Type": "codex",
        "Account": "arondo@gmail.com",
        "Plan": "Plus",
        "DefaultModel": "gpt-6-sol",
        "WeeklyRemain": null,
        "WeeklyResetAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
    }, null, 2), 'utf-8');

    await expect(selectAgent(['agy', 'claude', 'codex'])).resolves.toMatchObject({
      agentType: 'codex',
      model: 'gpt-6.2-sol',
    });
  });

  test('does not select Claude Code when its latest quota entry uses API billing', async () => {
    await fs.copyFile(
      path.join(process.cwd(), 'tests', 'mocks', 'autoagent', 'agent', 'claude-latest-api-billing.json'),
      quotaPath,
    );

    const selected = await selectAgent(['agy', 'claude']);
    expect(selected?.agentType).not.toBe('claude');
  });

  test('passes only the selected agy quota group model options to automodel', async () => {
    await fs.writeFile(quotaPath, JSON.stringify({
      "antigravity_arondo@gmail.com_Google AI Pro": {
        "Type": "antigravity",
        "Account": "arondo@gmail.com",
        "Plan": "Google AI Pro",
        "DefaultModel": "",
        "GeminiWeeklyRemain": 0,
        "GeminiWeeklyResetsAt": null,
        "GeminiHourRemain": 0,
        "GeminiHourResetsAt": null,
        "OtherWeeklyRemain": 0.8,
        "OtherWeeklyResetsAt": null,
        "OtherHourRemain": 0.8,
        "OtherHourResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
    }, null, 2), 'utf-8');

    const selected = await selectAgent(['agy']);
    expect(selected).toMatchObject({
      agentType: 'antigravity',
      model: 'Claude Sonnet 5.5 (Medium)',
    });
    const optionIds = selected?.modelOptions?.map((option) => option.id) ?? [];
    expect(optionIds).toContain('claude-sonnet-5-5-medium');
    expect(optionIds.some((id) => id.startsWith('gemini-'))).toBeFalsy();
  });

  test('checks agy quota availability for the failed model group only', async () => {
    await fs.writeFile(quotaPath, JSON.stringify({
      "antigravity_arondo@gmail.com_Google AI Pro": {
        "Type": "antigravity",
        "Account": "arondo@gmail.com",
        "Plan": "Google AI Pro",
        "DefaultModel": "",
        "GeminiWeeklyRemain": 0,
        "GeminiWeeklyResetsAt": null,
        "GeminiHourRemain": 0,
        "GeminiHourResetsAt": null,
        "OtherWeeklyRemain": 0.8,
        "OtherWeeklyResetsAt": null,
        "OtherHourRemain": 0.8,
        "OtherHourResetsAt": null,
        "updatedAt": Math.floor(Date.now() / 1000),
      },
    }), 'utf-8');

    await expect(isQuotaAvailable('antigravity', 'gemini')).resolves.toBeFalsy();
    await expect(isQuotaAvailable('antigravity', 'other')).resolves.toBeTruthy();
  });

  test('C -> A: keeps Claude when quota ranking changes to agy', async ({ request }) => {
    await runTransitionTest(
      request,
      'C', 'A',
      'claude', 'claude',
      undefined, undefined,
      false,
      quotaPath
    );
  });

  test('A -> B: keeps the selected agy model without an automodel decision', async ({ request }) => {
    await runTransitionTest(
      request,
      'A', 'B',
      'antigravity', 'antigravity',
      'Gemini 4 Hydrogen (Medium)', 'Gemini 4 Hydrogen (Medium)',
      false,
      quotaPath
    );
  });

  test('A -> C: keeps agy when quota ranking changes to Claude', async ({ request }) => {
    await runTransitionTest(
      request,
      'A', 'C',
      'antigravity', 'antigravity',
      'Gemini 4 Hydrogen (Medium)', 'Gemini 4 Hydrogen (Medium)',
      false,
      quotaPath
    );
  });

  test('B -> C: keeps agy when quota ranking changes to Claude', async ({ request }) => {
    await runTransitionTest(
      request,
      'B', 'C',
      'antigravity', 'antigravity',
      'Claude Sonnet 5.5 (Medium)', 'Claude Sonnet 5.5 (Medium)',
      false,
      quotaPath
    );
  });

  test('B -> A: keeps the selected agy model without an automodel decision', async ({ request }) => {
    await runTransitionTest(
      request,
      'B', 'A',
      'antigravity', 'antigravity',
      'Claude Sonnet 5.5 (Medium)', 'Claude Sonnet 5.5 (Medium)',
      false,
      quotaPath
    );
  });

  test('C -> B: keeps Claude when quota ranking changes to agy', async ({ request }) => {
    await runTransitionTest(
      request,
      'C', 'B',
      'claude', 'claude',
      undefined, undefined,
      false,
      quotaPath
    );
  });

  test('A -> A: should carry agy conversation ID (--conversation) on second call in auto mode', async ({ request }) => {
    await runSameChoiceResumeTest(request, 'A', quotaPath);
  });

  test('B -> B: should carry agy conversation ID (--conversation) on second call in auto mode', async ({ request }) => {
    await runSameChoiceResumeTest(request, 'B', quotaPath);
  });

  test('C -> C: should carry session ID (--resume) on second call in auto mode', async ({ request }) => {
    await runSameChoiceResumeTest(request, 'C', quotaPath);
  });

  test('keeps the initially selected agent on follow-up messages while it still has quota', async ({ request }) => {
    // Choice C becomes the highest-ranked option for the follow-up, but choice A
    // still has usable hourly quota. Auto mode must retain the agent selected for
    // the first message rather than switch solely because the ranking changed.
    await runTransitionTest(
      request,
      'A', 'C',
      'antigravity', 'antigravity',
      'Gemini 4 Hydrogen (Medium)', undefined,
      false,
      quotaPath,
      '-locked'
    );
  });

  test('A -> A -> B -> A: keeps the initial agent through later quota ranking changes', async ({ request }) => {
    await runXXYXTest(request, 'A', 'B', quotaPath);
  });

  test('B -> B -> C -> B: keeps the initial agent through later quota ranking changes', async ({ request }) => {
    await runXXYXTest(request, 'B', 'C', quotaPath);
  });

  test('C -> C -> A -> C: keeps the initial agent through later quota ranking changes', async ({ request }) => {
    await runXXYXTest(request, 'C', 'A', quotaPath);
  });
});

function getQuotaForChoice(choiceId: 'A' | 'B' | 'C') {
  return {
    "antigravity_arondo@gmail.com_Google AI Pro": {
      "Type": "antigravity",
      "Account": "arondo@gmail.com",
      "Plan": "Google AI Pro",
      "DefaultModel": "Gemini 4 Hydrogen (Medium)",
      "GeminiWeeklyRemain": choiceId === 'A' ? 0.9 : 0.1,
      "GeminiWeeklyResetsAt": null,
      "GeminiHourRemain": 1.0,
      "GeminiHourResetsAt": null,
      "OtherWeeklyRemain": choiceId === 'B' ? 0.9 : 0.1,
      "OtherWeeklyResetsAt": null,
      "OtherHourRemain": 1.0,
      "OtherHourResetsAt": null,
      "updatedAt": Math.floor(Date.now() / 1000)
    },
    "claude_arondo@gmail.com_Claude Pro account": {
      "Type": "claude",
      "Account": "arondo@gmail.com",
      "Plan": "Claude Pro account",
      "DefaultModel": "Default (Sonnet 5 · Efficient for routine tasks)",
      "HourRemain": 1.0,
      "HourResetAt": null,
      "WeekRemain": choiceId === 'C' ? 0.9 : 0.1,
      "WeekResetsAt": null,
      "updatedAt": Math.floor(Date.now() / 1000)
    },
    // Kept permanently low so it never outscores the A/B/C choice under test,
    // regardless of whether the test runner's PATH happens to expose a real
    // codex binary alongside the agy/claude mocks.
    "codex_arondo@gmail.com_Plus": {
      "Type": "codex",
      "Account": "arondo@gmail.com",
      "Plan": "Plus",
      "DefaultModel": "gpt-6-sol",
      "WeeklyRemain": 0.1,
      "WeeklyResetAt": null,
      "updatedAt": Math.floor(Date.now() / 1000)
    }
  };
}

async function runTransitionTest(
  request: any,
  fromChoice: 'A' | 'B' | 'C',
  toChoice: 'A' | 'B' | 'C',
  expectedFromAgent: 'claude' | 'antigravity',
  expectedToAgent: 'claude' | 'antigravity',
  expectedFromModel: string | undefined,
  expectedToModel: string | undefined,
  isAgentSwitch: boolean,
  quotaPath: string,
  runnerNameSuffix = ''
) {
  const mockBinDir = `${path.resolve(__dirname, '../../../mocks/bin/agy')}:${path.resolve(__dirname, '../../../mocks/bin/claude')}`;

  const agyLogDir = path.join(os.tmpdir(), `mock_automode_agy_logs_${Math.random().toString(36).slice(2)}`);
  const claudeLogDir = path.join(os.tmpdir(), `mock_automode_claude_logs_${Math.random().toString(36).slice(2)}`);

  await fs.mkdir(agyLogDir, { recursive: true }).catch(() => {});
  await fs.mkdir(claudeLogDir, { recursive: true }).catch(() => {});
  await fs.mkdir('/tmp/test-repo', { recursive: true }).catch(() => {});

  // Write initial quota
  await fs.writeFile(quotaPath, JSON.stringify(getQuotaForChoice(fromChoice), null, 2), 'utf-8');

  const name = `runner-${fromChoice}-to-${toChoice}${runnerNameSuffix}-${Math.random().toString(36).slice(2)}`;
  console.log(`[automode-test] Spawning runner for ${fromChoice} -> ${toChoice}...`);
  const result = await setupRunner(request, name, mockBinDir, {
    AGY_DIR_LOG: agyLogDir,
    CLAUDE_DIR_LOG: claudeLogDir,
  });
  const runnerProcess = result.runnerProcess;
  const runnerId = result.runnerId;

  try {
    // Start session in "auto" mode
    console.log('[automode-test] Creating session in auto mode...');
    const createRes = await request.post('/api/sessions', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        prompt: 'Hello Automode 1',
        repoPath: '/tmp/test-repo',
        runnerId: runnerId,
        agentType: 'auto',
      }
    });
    expect(createRes.status()).toBe(201);
    const session = await createRes.json();
    const sessionId = session.id;

    // Wait for it to complete
    await waitForSessionNotRunning(request, sessionId);

    // Verify the first run selected expectedFromAgent
    const { runMsgs: runMsgs1 } = await waitForRunMessages(request, sessionId, 1);
    expect(runMsgs1.length).toBe(1);
    expect(runMsgs1[0].resolvedAgentType).toBe(expectedFromAgent);
    await expectAutomodelLog(sessionId, runMsgs1[0].id);

    // Write second quota
    await fs.writeFile(quotaPath, JSON.stringify(getQuotaForChoice(toChoice), null, 2), 'utf-8');

    // Send follow-up message to trigger transition
    console.log('[automode-test] Sending follow-up message...');
    const msgRes = await request.post(`/api/sessions/${sessionId}/messages`, {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        message: 'what do I said before?',
      }
    });
    expect(msgRes.status()).toBe(200);

    // Wait for follow-up run to complete
    await waitForSessionNotRunning(request, sessionId);

    // Verify that the second run selected expectedToAgent
    const { runMsgs: runMsgs2 } = await waitForRunMessages(request, sessionId, 2);
    expect(runMsgs2.length).toBe(2);
    expect(runMsgs2[1].resolvedAgentType).toBe(expectedToAgent);
    await expectAutomodelLog(sessionId, runMsgs2[1].id);

    const secondRunMsg = runMsgs2[1];
    console.log(`[automode-test] Second run prompt:\n${secondRunMsg.prompt}`);

    if (isAgentSwitch) {
      // Assert that the context of previous conversation is prepended to the prompt
      const prevLabel = expectedFromAgent === 'claude' ? 'Claude Code' : 'Antigravity CLI';
      const mockLabel = expectedFromAgent === 'claude' ? 'claude' : 'agy';

      expect(secondRunMsg.prompt).toContain(`[Previous conversation context from ${prevLabel}]`);
      expect(secondRunMsg.prompt).toContain('User: Hello Automode 1');
      expect(secondRunMsg.prompt).toContain(`Mock ${mockLabel} received: Hello Automode 1`);
      expect(secondRunMsg.prompt).toContain('[End of previous context]');
      expect(secondRunMsg.prompt).toContain('what do I said before?');
    } else {
      // Assert it did NOT prepend cross-agent context since it's the same agent
      expect(secondRunMsg.prompt).not.toContain('[Previous conversation context from');
      expect(secondRunMsg.prompt).toBe('what do I said before?');
    }

    // Verify commands option `--model` changes as expected
    if (expectedToModel) {
      expect(secondRunMsg.content).toContain(`--model "${expectedToModel}"`);
    }

    // Cleanup session
    await request.delete(`/api/sessions/${sessionId}`, {
      headers: { 'x-arondo-token': 'test-token-123456' }
    });
  } finally {
    await teardownRunner(runnerProcess);
    await fs.rm(agyLogDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(claudeLogDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm('/tmp/test-repo', { recursive: true, force: true }).catch(() => {});
  }
}

async function expectAutomodelLog(sessionId: string, messageId: string) {
  const autoagentPath = path.join(CONFIG_DIR_RUNTIME, 'sessions', sessionId, 'logs', `${messageId}.autoagent.log`);
  const autoagentLog = await fs.readFile(autoagentPath, 'utf-8');
  expect(autoagentLog).toContain('# autoagent');
  expect(autoagentLog).toContain('## Input');
  expect(autoagentLog).toContain('## Result');
  const logPath = path.join(CONFIG_DIR_RUNTIME, 'sessions', sessionId, 'logs', `${messageId}.automodel.log`);
  const log = await fs.readFile(logPath, 'utf-8');
  expect(log).toContain('# automodel');
  expect(log).toContain('## Input');
  expect(log).toContain('## Result');
}

async function runSameChoiceResumeTest(
  request: any,
  choice: 'A' | 'B' | 'C',
  quotaPath: string
) {
  const mockBinDir = `${path.resolve(__dirname, '../../../mocks/bin/agy')}:${path.resolve(__dirname, '../../../mocks/bin/claude')}`;
  const agyLogDir = path.join(os.tmpdir(), `mock_automode_agy_same_${Math.random().toString(36).slice(2)}`);
  const claudeLogDir = path.join(os.tmpdir(), `mock_automode_claude_same_${Math.random().toString(36).slice(2)}`);

  await fs.mkdir(agyLogDir, { recursive: true }).catch(() => {});
  await fs.mkdir(claudeLogDir, { recursive: true }).catch(() => {});
  await fs.mkdir('/tmp/test-repo', { recursive: true }).catch(() => {});

  // Fix quota so the same choice wins both times
  await fs.writeFile(quotaPath, JSON.stringify(getQuotaForChoice(choice), null, 2), 'utf-8');

  const name = `runner-${choice}-to-${choice}-${Math.random().toString(36).slice(2)}`;
  const result = await setupRunner(request, name, mockBinDir, {
    AGY_DIR_LOG: agyLogDir,
    CLAUDE_DIR_LOG: claudeLogDir,
  });
  const runnerProcess = result.runnerProcess;
  const runnerId = result.runnerId;

  try {
    // First call
    const createRes = await request.post('/api/sessions', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        prompt: 'Hello Same Choice 1',
        repoPath: '/tmp/test-repo',
        runnerId: runnerId,
        agentType: 'auto',
      }
    });
    expect(createRes.status()).toBe(201);
    const session = await createRes.json();
    const sessionId = session.id;

    await waitForSessionNotRunning(request, sessionId);

    // Verify first run chose the expected choice and has no resume flag yet
    const { runMsgs: runMsgs1 } = await waitForRunMessages(request, sessionId, 1);
    expect(runMsgs1.length).toBe(1);

    const expectedAgent = choice === 'C' ? 'claude' : 'antigravity';
    expect(runMsgs1[0].resolvedAgentType).toBe(expectedAgent);

    if (choice === 'C') {
      // Claude: first call has --session-id, not --resume
      expect(runMsgs1[0].content).toContain(`--session-id "${sessionId}"`);
      expect(runMsgs1[0].content).not.toContain('--resume');
    } else {
      // agy: first call has no --conversation flag
      expect(runMsgs1[0].content).not.toContain('--conversation');
      // Wait for saveAgySessionId to finish writing (it runs after DB update)
      await waitForAgySessionMapped(sessionId);
    }

    // Second call (same quota → same choice)
    const msgRes = await request.post(`/api/sessions/${sessionId}/messages`, {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { message: 'Hello Same Choice 2' }
    });
    expect(msgRes.status()).toBe(200);

    await waitForSessionNotRunning(request, sessionId);

    const { runMsgs: runMsgs2 } = await waitForRunMessages(request, sessionId, 2);
    expect(runMsgs2.length).toBe(2);
    expect(runMsgs2[1].resolvedAgentType).toBe(expectedAgent);

    const secondCmd = runMsgs2[1].content;
    console.log(`[automode-test] ${choice}->${choice} second run command:\n${secondCmd}`);

    if (choice === 'C') {
      // Claude: second call must use --resume instead of --session-id
      expect(secondCmd).toContain(`--resume "${sessionId}"`);
      expect(secondCmd).not.toContain('--session-id');
    } else {
      // agy: second call must carry --conversation <agyConversationId>
      expect(secondCmd).toContain('--conversation');
      expect(secondCmd).not.toContain('--prompt "$(< "$ARONDO_PROMPT_FILE") --add-dir');
    }

    await request.delete(`/api/sessions/${sessionId}`, {
      headers: { 'x-arondo-token': 'test-token-123456' }
    });
  } finally {
    await teardownRunner(runnerProcess);
    await fs.rm(agyLogDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(claudeLogDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm('/tmp/test-repo', { recursive: true, force: true }).catch(() => {});
  }
}

async function runXXYXTest(
  request: any,
  X: 'A' | 'B' | 'C',
  Y: 'A' | 'B' | 'C',
  quotaPath: string
) {
  const mockBinDir = `${path.resolve(__dirname, '../../../mocks/bin/agy')}:${path.resolve(__dirname, '../../../mocks/bin/claude')}`;
  const agyLogDir = path.join(os.tmpdir(), `mock_automode_agy_xxyx_${X}_${Y}_${Math.random().toString(36).slice(2)}`);
  const claudeLogDir = path.join(os.tmpdir(), `mock_automode_claude_xxyx_${X}_${Y}_${Math.random().toString(36).slice(2)}`);

  await fs.mkdir(agyLogDir, { recursive: true }).catch(() => {});
  await fs.mkdir(claudeLogDir, { recursive: true }).catch(() => {});
  await fs.mkdir('/tmp/test-repo', { recursive: true }).catch(() => {});

  const getAgentInfo = (choice: 'A' | 'B' | 'C') => {
    if (choice === 'C') return { agent: 'claude', model: undefined };
    if (choice === 'A') return { agent: 'antigravity', model: 'Gemini 4 Hydrogen (Medium)' };
    return { agent: 'antigravity', model: 'Claude Sonnet 5.5 (Medium)' };
  };

  const xInfo = getAgentInfo(X);

  // Setup runner with choice X first
  await fs.writeFile(quotaPath, JSON.stringify(getQuotaForChoice(X), null, 2), 'utf-8');

  const name = `runner-${X}-${Y}-${Math.random().toString(36).slice(2)}`;
  const result = await setupRunner(request, name, mockBinDir, {
    AGY_DIR_LOG: agyLogDir,
    CLAUDE_DIR_LOG: claudeLogDir,
  });
  const runnerProcess = result.runnerProcess;
  const runnerId = result.runnerId;

  try {
    // 1. First call: X ("Hello X1")
    const createRes = await request.post('/api/sessions', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        prompt: `Hello ${X}1`,
        repoPath: '/tmp/test-repo',
        runnerId: runnerId,
        agentType: 'auto',
      }
    });
    expect(createRes.status()).toBe(201);
    const session = await createRes.json();
    const sessionId = session.id;

    await waitForSessionNotRunning(request, sessionId);

    // Verify Call 1 ran X
    const { runMsgs: runMsgs1 } = await waitForRunMessages(request, sessionId, 1);
    expect(runMsgs1.length).toBe(1);
    expect(runMsgs1[0].resolvedAgentType).toBe(xInfo.agent);
    if (xInfo.model) {
      expect(runMsgs1[0].content).toContain(`--model "${xInfo.model}"`);
    }

    if (xInfo.agent === 'antigravity') {
      await waitForAgySessionMapped(sessionId);
    }

    // 2. Second call: X ("Hello X2")
    const msgRes2 = await request.post(`/api/sessions/${sessionId}/messages`, {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { message: `Hello ${X}2` }
    });
    expect(msgRes2.status()).toBe(200);
    await waitForSessionNotRunning(request, sessionId);

    // Verify Call 2 carried X's conversation ID or session ID
    const { runMsgs: runMsgs2 } = await waitForRunMessages(request, sessionId, 2);
    expect(runMsgs2.length).toBe(2);
    if (xInfo.agent === 'antigravity') {
      expect(runMsgs2[1].content).toContain('--conversation');
    } else {
      expect(runMsgs2[1].content).toContain(`--resume "${sessionId}"`);
    }

    // 3. Third call: quota ranking changes to Y, but X remains locked.
    // Write choice Y quota
    await fs.writeFile(quotaPath, JSON.stringify(getQuotaForChoice(Y), null, 2), 'utf-8');

    const msgRes3 = await request.post(`/api/sessions/${sessionId}/messages`, {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { message: `Hello ${Y}` }
    });
    expect(msgRes3.status()).toBe(200);
    await waitForSessionNotRunning(request, sessionId);

    // Verify Call 3 retained X.
    const { runMsgs: runMsgs3 } = await waitForRunMessages(request, sessionId, 3);
    expect(runMsgs3.length).toBe(3);
    expect(runMsgs3[2].resolvedAgentType).toBe(xInfo.agent);
    if (xInfo.model) {
      expect(runMsgs3[2].content).toContain(`--model "${xInfo.model}"`);
    }

    // 4. Fourth call: restore X's quota ranking.
    // Write choice X quota back
    await fs.writeFile(quotaPath, JSON.stringify(getQuotaForChoice(X), null, 2), 'utf-8');

    const msgRes4 = await request.post(`/api/sessions/${sessionId}/messages`, {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { message: 'what do I said before?' }
    });
    expect(msgRes4.status()).toBe(200);
    await waitForSessionNotRunning(request, sessionId);

    // Verify Call 4 continues X's conversation.
    const { runMsgs: runMsgs4 } = await waitForRunMessages(request, sessionId, 4);
    expect(runMsgs4.length).toBe(4);

    expect(runMsgs4[3].resolvedAgentType).toBe(xInfo.agent);
    if (xInfo.agent === 'antigravity') {
      expect(runMsgs4[3].content).toContain('--conversation');
    } else {
      expect(runMsgs4[3].content).toContain(`--resume "${sessionId}"`);
    }

    // Get the log for call 4 to check if mock output has Y's prompt
    const logRes = await request.get(`/api/sessions/${sessionId}/log?messageId=${runMsgs4[3].id}`, {
      headers: { 'x-arondo-token': 'test-token-123456' }
    });
    expect(logRes.status()).toBe(200);
    const logText = await logRes.text();

    expect(logText).toContain(`Hello ${X}1`);
    expect(logText).toContain(`Hello ${X}2`);
    expect(logText).toContain(`Hello ${Y}`);

    // Cleanup session
    await request.delete(`/api/sessions/${sessionId}`, {
      headers: { 'x-arondo-token': 'test-token-123456' }
    });
  } finally {
    await teardownRunner(runnerProcess);
    await fs.rm(agyLogDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(claudeLogDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm('/tmp/test-repo', { recursive: true, force: true }).catch(() => {});
  }
}
