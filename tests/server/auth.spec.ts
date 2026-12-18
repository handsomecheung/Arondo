import { test, expect } from '@playwright/test';
import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

type ClientTokenResponse = {
  uuid: string;
  name?: string;
  tokenPrefix?: string;
  token?: string;
  tokenHash?: string;
};

test.describe('Authentication API tests', () => {
  test('should allow public access to GET /ping without tokens', async ({ request }) => {
    const response = await request.get('/ping');
    expect(response.ok()).toBeTruthy();
    const text = await response.text();
    expect(text).toBe('pong');
  });

  test('should reject GET /api/runners without a token (403 Forbidden)', async ({ request }) => {
    const response = await request.get('/api/runners');
    expect(response.status()).toBe(403);
  });

  test('should reject GET /api/runners with invalid token (403 Forbidden)', async ({ request }) => {
    const response = await request.get('/api/runners', {
      headers: {
        'x-arondo-token': 'invalid-token-value'
      }
    });
    expect(response.status()).toBe(403);
  });

  test('should reject GET /api/global-rules without a token (401 Unauthorized)', async ({ request }) => {
    const response = await request.get('/api/global-rules');
    expect(response.status()).toBe(401);
  });

  test('should reject GET /api/global-rules with invalid token (401 Unauthorized)', async ({ request }) => {
    const response = await request.get('/api/global-rules', {
      headers: {
        'x-arondo-token': 'invalid-token-value'
      }
    });
    expect(response.status()).toBe(401);
  });

  test('should authenticate GET /api/runners with token via x-arondo-token header', async ({ request }) => {
    const response = await request.get('/api/runners', {
      headers: {
        'x-arondo-token': 'test-token-123456'
      }
    });
    expect(response.status()).toBe(200);
    const list = await response.json();
    expect(Array.isArray(list)).toBeTruthy();
  });

  test('should authenticate GET /api/runners with token via query parameter', async ({ request }) => {
    const response = await request.get('/api/runners?token=test-token-123456');
    expect(response.status()).toBe(200);
    const list = await response.json();
    expect(Array.isArray(list)).toBeTruthy();
  });

  // Regression test for an arondo.json corruption bug: concurrent
  // read-modify-write calls against arondo.json (e.g. several admins
  // creating tokens around the same time, or a token create racing a
  // runner reconnect's bindRunnerToken) used to interleave and could drop
  // tokens or corrupt the file. lib/auth.ts now serializes every mutation
  // through updateTokensConfig()'s per-file lock.
  test('concurrent client token creation does not corrupt arondo.json or drop tokens', async ({ request }) => {
    const total = 15;
    const names = Array.from({ length: total }, (_, i) => `Concurrent Token ${crypto.randomUUID()}-${i}`);

    const createResponses = await Promise.all(
      names.map((name) =>
        request.post('/api/auth/client-tokens', {
          headers: { 'x-arondo-token': 'test-token-123456' },
          data: { name },
        })
      )
    );

    for (const res of createResponses) {
      expect(res.status()).toBe(200);
    }

    const listRes = await request.get('/api/auth/client-tokens', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(listRes.status()).toBe(200);
    const tokens = await listRes.json() as ClientTokenResponse[];

    for (const name of names) {
      const entry = tokens.find((t) => t.name === name);
      expect(entry).toBeTruthy();
      expect(entry?.token).toBeUndefined();
      expect(entry?.tokenHash).toBeUndefined();
    }

    // Verify only tokenHash (not plaintext token) is persisted to arondo.json
    const createdPayloads = await Promise.all(createResponses.map((res) => res.json()));
    const configDir = process.env.ARONDO_CONFIG_DIR || path.join(os.tmpdir(), 'arondo-test-config');
    const persisted = JSON.parse(await fs.readFile(path.join(configDir, 'arondo.json'), 'utf-8'));
    for (const created of createdPayloads) {
      const stored = persisted.clients.find((c: { uuid: string }) => c.uuid === created.uuid);
      expect(stored).toBeTruthy();
      expect(stored.token).toBeUndefined();
      expect(stored.tokenHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(stored.tokenPrefix).toBe(created.token.slice(0, 3));
    }

    // Clean up the tokens created by this test by uuid.
    await Promise.all(
      createdPayloads.map(({ uuid }) =>
        request.delete(`/api/auth/client-tokens?uuid=${uuid}`, {
          headers: { 'x-arondo-token': 'test-token-123456' },
        })
      )
    );
  });

  test('settings stored in arondo.json survive token updates', async ({ request }) => {
    const settingsRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { sessionArchiveDays: 3, automationSessionRetentionHours: 0.5, showHiddenFiles: false },
    });
    expect(settingsRes.status()).toBe(200);
    await expect(settingsRes.json()).resolves.toMatchObject({
      sessionArchiveDays: 3,
      automationSessionRetentionHours: 0.5,
      showHiddenFiles: false,
    });

    const tokenRes = await request.post('/api/auth/client-tokens', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { name: `Settings Preservation ${crypto.randomUUID()}` },
    });
    expect(tokenRes.status()).toBe(200);
    const { uuid } = await tokenRes.json();

    const getSettingsRes = await request.get('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(getSettingsRes.status()).toBe(200);
    await expect(getSettingsRes.json()).resolves.toMatchObject({
      sessionArchiveDays: 3,
      automationSessionRetentionHours: 0.5,
      showHiddenFiles: false,
    });

    await request.delete(`/api/auth/client-tokens?uuid=${uuid}`, {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
  });

  test('rejects an invalid automation session retention period', async ({ request }) => {
    const response = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { automationSessionRetentionHours: 0 },
    });

    expect(response.status()).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: 'automationSessionRetentionHours must be a positive number',
    });
  });

  test('automodel API key env var names are stored in settings and resolved against server env', async ({ request }) => {
    const settingsRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        llmApiKeys: {
          ENV_ANTHROPIC_API_KEY: 'CUSTOM_ANTHROPIC_ENV',
          ENV_OPENAI_API_KEY: 'CUSTOM_OPENAI_ENV',
          ENV_GOOGLE_GENERATIVE_AI_API_KEY: 'CUSTOM_GOOGLE_ENV',
        },
      },
    });
    expect(settingsRes.status()).toBe(200);
    const settingsBody = await settingsRes.json();
    expect(settingsBody.llmApiKeys.ENV_ANTHROPIC_API_KEY).toMatchObject({
      configured: false,
      envVarName: 'CUSTOM_ANTHROPIC_ENV',
      customEnvVarName: 'CUSTOM_ANTHROPIC_ENV',
      source: 'none',
    });

    const configDir = process.env.ARONDO_CONFIG_DIR || path.join(os.tmpdir(), 'arondo-test-config');
    const raw = await fs.readFile(path.join(configDir, 'arondo.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.setitngs.llmApiKeys).toMatchObject({
      ENV_ANTHROPIC_API_KEY: 'CUSTOM_ANTHROPIC_ENV',
      ENV_OPENAI_API_KEY: 'CUSTOM_OPENAI_ENV',
      ENV_GOOGLE_GENERATIVE_AI_API_KEY: 'CUSTOM_GOOGLE_ENV',
    });

    const clearRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        llmApiKeys: {
          ENV_ANTHROPIC_API_KEY: null,
          ENV_OPENAI_API_KEY: null,
          ENV_GOOGLE_GENERATIVE_AI_API_KEY: null,
        },
      },
    });
    expect(clearRes.status()).toBe(200);
    const clearBody = await clearRes.json();
    expect(clearBody.llmApiKeys.ENV_ANTHROPIC_API_KEY).toMatchObject({
      configured: false,
      envVarName: 'ANTHROPIC_API_KEY',
      source: 'none',
    });
    expect(clearBody.llmApiKeys.ENV_ANTHROPIC_API_KEY.customEnvVarName).toBeUndefined();
  });

  test('enableAutomodel defaults to false and can be toggled via settings API', async ({ request }) => {
    const getInitialRes = await request.get('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(getInitialRes.status()).toBe(200);
    const initialBody = await getInitialRes.json();
    expect(typeof initialBody.enableAutomodel).toBe('boolean');

    // Toggle on
    const enableRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { enableAutomodel: true },
    });
    expect(enableRes.status()).toBe(200);
    const enabledBody = await enableRes.json();
    expect(enabledBody.enableAutomodel).toBe(true);

    const getEnabledRes = await request.get('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(getEnabledRes.status()).toBe(200);
    expect((await getEnabledRes.json()).enableAutomodel).toBe(true);

    // Toggle off
    const disableRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: { enableAutomodel: false },
    });
    expect(disableRes.status()).toBe(200);
    expect((await disableRes.json()).enableAutomodel).toBe(false);

    const getDisabledRes = await request.get('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(getDisabledRes.status()).toBe(200);
    expect((await getDisabledRes.json()).enableAutomodel).toBe(false);
  });

  test('when enableAutomodel is false, automodel remains disabled even if API keys are configured', async ({ request }) => {
    await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        enableAutomodel: false,
        llmApiKeys: {
          ENV_ANTHROPIC_API_KEY: 'CUSTOM_ANTHROPIC_ENV',
        },
      },
    });

    const { getAutomodelConfig, isAutomodelEnabled } = await import('../../lib/llm/config');

    expect(isAutomodelEnabled()).toBe(false);
    expect(getAutomodelConfig()).toBeNull();

    // Clean up to prevent polluting subsequent tests
    await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        llmApiKeys: {
          ENV_ANTHROPIC_API_KEY: '',
        },
      },
    });
  });

  test('agentModels default configuration is provided and can be updated via settings API', async ({ request }) => {
    const getRes = await request.get('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(getRes.status()).toBe(200);
    const body = await getRes.json();
    expect(body.agentModels).toBeDefined();
    expect(body.agentModels.antigravity.gemini.defaultModel).toBe('Gemini 4 Hydrogen (Medium)');
    expect(body.agentModels.antigravity.gemini.availableModels.some((m: string) => m.startsWith('Gemini 4 Hydrogen (High)'))).toBe(true);
    expect(body.agentModels.antigravity.gemini.availableModels.some((m: string) => m.startsWith('Gemini 3.5 Flash (Medium)'))).toBe(false);
    expect(body.agentModels.antigravity.other.defaultModel).toBe('Claude Sonnet 5.5 (Medium)');
    expect(body.agentModels.claude.defaultModel).toBe('opus');
    expect(body.agentModels.claude.availableModels.some((m: string) => m.startsWith('opus'))).toBe(true);
    expect(body.agentModels.codex.defaultModel).toBe('gpt-6.2-sol');
    expect(body.agentModels.codex.availableModels.some((m: string) => m.startsWith('gpt-6.1-sol'))).toBe(true);

    // Update agentModels
    const postRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        agentModels: {
          antigravity: {
            gemini: {
              defaultModel: 'Gemini 3.7 Flash (Medium)',
              availableModels: ['Gemini 3.7 Flash (High)', 'Gemini 3.7 Flash (Medium)'],
            },
            other: {
              defaultModel: 'Claude Opus 4.6 (Thinking)',
              availableModels: ['Claude Opus 4.6 (Thinking)'],
            },
          },
          claude: {
            defaultModel: 'claude-3-5-sonnet-20241022',
            availableModels: ['claude-3-5-sonnet-20241022'],
          },
          codex: {
            defaultModel: 'gpt-5.5 high',
            availableModels: ['gpt-5.5 medium', 'gpt-5.5 high'],
          },
        },
      },
    });
    expect(postRes.status()).toBe(200);
    const updatedBody = await postRes.json();
    expect(updatedBody.agentModels.antigravity.gemini.defaultModel).toBe('Gemini 3.7 Flash (Medium)');
    expect(updatedBody.agentModels.antigravity.gemini.availableModels).toEqual([
      'Gemini 3.7 Flash (High)',
      'Gemini 3.7 Flash (Medium)',
    ]);
    expect(updatedBody.agentModels.antigravity.other.defaultModel).toBe('Claude Opus 4.6 (Thinking)');
    expect(updatedBody.agentModels.claude.defaultModel).toBe('claude-3-5-sonnet-20241022');
    expect(updatedBody.agentModels.codex.defaultModel).toBe('gpt-5.5 high');

    // Verify persistence with GET
    const verifyRes = await request.get('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
    });
    expect(verifyRes.status()).toBe(200);
    const persisted = await verifyRes.json();
    expect(persisted.agentModels.antigravity.gemini.defaultModel).toBe('Gemini 3.7 Flash (Medium)');
    expect(persisted.agentModels.antigravity.other.defaultModel).toBe('Claude Opus 4.6 (Thinking)');
    expect(persisted.agentModels.claude.defaultModel).toBe('claude-3-5-sonnet-20241022');
    expect(persisted.agentModels.codex.defaultModel).toBe('gpt-5.5 high');

    // Restore original agentModels to prevent polluting subsequent tests
    const restoreRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        agentModels: body.agentModels,
      },
    });
    expect(restoreRes.status()).toBe(200);
  });

  test('rejects invalid agentModels payload with 400 Bad Request', async ({ request }) => {
    const invalidRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        agentModels: 'not-an-object',
      },
    });
    expect(invalidRes.status()).toBe(400);

    const invalidAgentRes = await request.post('/api/settings', {
      headers: { 'x-arondo-token': 'test-token-123456' },
      data: {
        agentModels: {
          antigravity: {
            gemini: {
              defaultModel: 123, // must be string
            },
          },
        },
      },
    });
    expect(invalidAgentRes.status()).toBe(400);
  });
});
