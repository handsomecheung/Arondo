import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import migrateRemoveArgon from '../../migration/2026-12-10-remove-gemini-4-argon.mjs';

async function withConfigDir(config: unknown, run: (configDir: string) => Promise<void>) {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-remove-argon-'));
  try {
    await fs.writeFile(path.join(configDir, 'arondo.json'), JSON.stringify(config, null, 2), 'utf8');
    await run(configDir);
  } finally {
    await fs.rm(configDir, { recursive: true, force: true });
  }
}

test('removes retired Gemini 4 Argon models from stored agent settings', async () => {
  await withConfigDir({
    setitngs: {
      agentModels: {
        antigravity: {
          gemini: {
            defaultModel: 'Gemini 4 Argon (Medium) # retired default',
            availableModels: [
              'Gemini 4 Carbon (Medium) # keep',
              'Gemini 4 Argon (Low) # retired',
              'Gemini 4 Argon (High)',
              'Orchestrator (Argon) # retired',
            ],
          },
          other: {
            defaultModel: 'Claude Sonnet 5.5 (Medium)',
            availableModels: ['Claude Sonnet 5.5 (Medium) # keep'],
          },
          argon: { availableModels: ['Gemini 4 Argon (Medium)'] },
        },
        opencode: {
          defaultModel: 'opencode-go/gemini-4-argon#high # retired',
          availableModels: ['opencode-go/gemini-4-argon#low', 'opencode-go/glm-5.3 # keep'],
          freeModels: ['opencode-go/gemini-4-argon#high', 'opencode/big-pickle'],
        },
      },
    },
  }, async (configDir) => {
    await migrateRemoveArgon({ configDir });
    const config = JSON.parse(await fs.readFile(path.join(configDir, 'arondo.json'), 'utf8'));
    const agentModels = config.setitngs.agentModels;

    expect(agentModels.antigravity.gemini.availableModels).toEqual(['Gemini 4 Carbon (Medium) # keep']);
    expect(agentModels.antigravity.gemini.defaultModel).toBeUndefined();
    expect(agentModels.antigravity.other.availableModels).toEqual(['Claude Sonnet 5.5 (Medium) # keep']);
    expect(agentModels.antigravity.other.defaultModel).toBe('Claude Sonnet 5.5 (Medium)');
    expect(agentModels.antigravity.argon).toBeUndefined();

    expect(agentModels.opencode.availableModels).toEqual(['opencode-go/glm-5.3 # keep']);
    expect(agentModels.opencode.freeModels).toEqual(['opencode/big-pickle']);
    expect(agentModels.opencode.defaultModel).toBeUndefined();
  });
});

test('removes retired Gemini 4 Argon models from flat Antigravity settings', async () => {
  await withConfigDir({
    agentModels: {
      antigravity: {
        defaultModel: 'Gemini 4 Argon (High)',
        availableModels: ['Gemini 4 Hydrogen (Medium)', 'Gemini 4 Argon (High)', 'Claude Sonnet 5.5 (Medium)'],
      },
    },
  }, async (configDir) => {
    await migrateRemoveArgon({ configDir });
    const config = JSON.parse(await fs.readFile(path.join(configDir, 'arondo.json'), 'utf8'));
    const antigravity = config.agentModels.antigravity;

    expect(antigravity.availableModels).toEqual(['Gemini 4 Hydrogen (Medium)', 'Claude Sonnet 5.5 (Medium)']);
    expect(antigravity.defaultModel).toBeUndefined();
  });
});
