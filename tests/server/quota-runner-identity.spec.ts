import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { runnerManager, type RunnerAgentQuotaRef } from '../../lib/runner-manager';
import { getConfigDir } from '../../lib/config';

const manager = runnerManager as unknown as {
  onQuotaUpdate(runnerId: string, payload: { agent: string; quota: Record<string, unknown> }): Promise<void>;
  runners: Map<string, { info: { id: string; quotaAgents: RunnerAgentQuotaRef[] } }>;
};

for (const [agent, type] of Object.entries({
  claude: 'claude', agy: 'antigravity', codex: 'codex', opencode: 'opencode',
})) {
  test(`${agent} isolates unidentified accounts by runner and shares known accounts`, async () => {
    const configDir = getConfigDir();
    const quotaPath = path.join(configDir, 'autoagent', 'agent', 'quota.json');
    const previousQuota = await fs.readFile(quotaPath, 'utf-8').catch(() => null);
    const runnerIds = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of runnerIds) {
      manager.runners.set(id, {
        info: { id, quotaAgents: [{ Type: type, Account: 'unknown', Plan: 'Test' }] },
      });
    }
    try {
      for (const account of ['unknown', ' UNKNOWN ', '', '  ', undefined, null, 'unauthenticated']) {
        await Promise.all(runnerIds.map((id, index) => manager.onQuotaUpdate(id, {
          agent,
          quota: { Account: account, Plan: 'Test', WeeklyRemain: index ? 0.8 : 0.2 },
        })));
        const quotas = JSON.parse(await fs.readFile(quotaPath, 'utf-8'));
        for (const [index, id] of runnerIds.entries()) {
          expect(quotas[`${type}_${id}_Test`]).toMatchObject({
            Account: id, Type: type, Plan: 'Test', WeeklyRemain: index ? 0.8 : 0.2,
          });
          const expectedRefs = [{ Type: type, Account: id, Plan: 'Test' }];
          expect(manager.runners.get(id)?.info.quotaAgents).toEqual(expectedRefs);
          const saved = JSON.parse(await fs.readFile(path.join(configDir, 'runners', id, 'runner.json'), 'utf-8'));
          expect(saved.quotaAgents).toEqual(expectedRefs);
        }
      }

      const knownAccount = `${crypto.randomUUID()}@example.com`;
      for (const [index, id] of runnerIds.entries()) {
        await manager.onQuotaUpdate(id, {
          agent, quota: { Account: knownAccount, Plan: 'Test', WeeklyRemain: index ? 0.6 : 0.4 },
        });
      }
      const quotas = JSON.parse(await fs.readFile(quotaPath, 'utf-8'));
      expect(quotas[`${type}_${knownAccount}_Test`]).toMatchObject({ Account: knownAccount, WeeklyRemain: 0.6 });
      for (const id of runnerIds) {
        expect(manager.runners.get(id)?.info.quotaAgents).toEqual([
          { Type: type, Account: knownAccount, Plan: 'Test' },
        ]);
      }
    } finally {
      for (const id of runnerIds) {
        manager.runners.delete(id);
        await fs.rm(path.join(configDir, 'runners', id), { recursive: true, force: true });
      }
      if (previousQuota !== null) await fs.writeFile(quotaPath, previousQuota);
      else await fs.rm(quotaPath, { force: true });
    }
  });
}
