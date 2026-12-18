import { test, expect } from '@playwright/test';
import { decideQuotaStep } from '../../lib/llm/quota';

test('Codex fallback uses authenticated identity instead of the server label', async () => {
  const envNames = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'];
  const originalEnv = envNames.map((name) => process.env[name]);
  const originalFetch = globalThis.fetch;
  const requests: Record<string, unknown>[] = [];
  let account = 'account-from-auth';
  const quota = {
    plan: 'unknown', defaultModel: 'GPT-6-Sol (reasoning medium)',
    fiveHourRemain: 0.95, fiveHourResetsAt: null,
    weeklyRemain: 0.99, weeklyResetsAt: null,
  };
  try {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'mock-google-key';
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({
          status: 'quota_extracted', quota: { ...quota, account }, reason: 'Quota is visible',
        }) }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const input = {
      agent: 'codex', step: 1, accountId: 'account-from-auth',
      paneText: 'Server: Local background server\nModel: GPT-6-Sol (reasoning medium)\n5h limit: 95% left\nWeekly limit: 99% left',
    };
    const result = await decideQuotaStep(input);
    expect(result?.quota).toMatchObject({ account: 'account-from-auth', fiveHourRemain: 0.95, weeklyRemain: 0.99 });
    const request = JSON.stringify(requests[0]);
    expect(request).toContain('account-from-auth');
    expect(request).toContain('Never use the Server value as account');
    expect(request).not.toContain('mock-google-key');

    account = 'Local background server';
    expect(await decideQuotaStep(input)).toBeNull();

    account = 'unknown';
    expect((await decideQuotaStep({ ...input, accountId: undefined }))?.quota?.account).toBe('unknown');
    expect(JSON.stringify(requests.at(-1))).toContain('No authenticated account ID is available');
  } finally {
    globalThis.fetch = originalFetch;
    envNames.forEach((name, index) => {
      if (originalEnv[index] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[index];
    });
  }
});
