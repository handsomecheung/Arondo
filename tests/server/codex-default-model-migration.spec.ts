import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import migrate from '../../migration/2026-12-18-update-codex-default-model.mjs';

test('updates the previous Codex default, preserves model entries, and is idempotent', async () => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-codex-default-'));
  const configFile = path.join(configDir, 'arondo.json');
  try {
    for (const legacy of [false, true]) {
      const agentModels = { codex: {
        defaultModel: 'gpt-6-sol',
        availableModels: ['custom-model # Keep', 'gpt-6-sol'],
      } };
      const config = legacy ? { agentModels } : { setitngs: { agentModels }, unrelated: 'keep' };
      await fs.writeFile(configFile, JSON.stringify(config));
      await migrate({ configDir });
      const migrated = JSON.parse(await fs.readFile(configFile, 'utf8'));
      const codex = (migrated.setitngs?.agentModels || migrated.agentModels).codex;
      expect(codex.defaultModel).toBe('gpt-6.2-sol');
      expect(codex.availableModels.slice(1)).toEqual(agentModels.codex.availableModels);
      expect(codex.availableModels[0]).toMatch(/^gpt-6\.2-sol #/);
      if (!legacy) expect(migrated.unrelated).toBe('keep');
      const before = await fs.readFile(configFile, 'utf8');
      await migrate({ configDir });
      expect(await fs.readFile(configFile, 'utf8')).toBe(before);
    }
  } finally {
    await fs.rm(configDir, { recursive: true, force: true });
  }
});

test('preserves custom and empty defaults and handles missing settings', async () => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-codex-default-'));
  const configFile = path.join(configDir, 'arondo.json');
  try {
    await migrate({ configDir });
    for (const config of [
      {},
      ...['custom-model', '', 'gpt-6.2-sol'].map((defaultModel) => ({
        setitngs: { agentModels: { codex: { defaultModel, availableModels: ['custom-model'] } } },
      })),
    ]) {
      const before = JSON.stringify(config);
      await fs.writeFile(configFile, before);
      await migrate({ configDir });
      expect(await fs.readFile(configFile, 'utf8')).toBe(before);
    }
    await fs.writeFile(configFile, JSON.stringify({ setitngs: { agentModels: { codex: {
      availableModels: ['gpt-6.2-sol # Already present'],
    } } } }));
    await migrate({ configDir });
    const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
    expect(config.setitngs.agentModels.codex).toEqual({
      defaultModel: 'gpt-6.2-sol', availableModels: ['gpt-6.2-sol # Already present'],
    });
  } finally {
    await fs.rm(configDir, { recursive: true, force: true });
  }
});
