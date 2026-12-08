import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { addMessage, updateMessage, getMessages } from '../../lib/store';
import { withFileLock, writeJsonAtomic, writeLockedFile, updateJsonFile } from '../../lib/fileLock';
import { runnerManager } from '../../lib/runner-manager';
import { getConfigDir } from '../../lib/config';

// Regression tests for the messages.json corruption bug: concurrent
// read-modify-write calls against the same project's (sessionless)
// messages.json used to interleave and either drop messages or leave the
// file with trailing garbage that failed JSON.parse.
test.describe('store.ts message concurrency', () => {
  test('concurrent addMessage calls on the same project do not corrupt or drop messages', async () => {
    const projectId = crypto.randomUUID();
    const total = 40;

    await Promise.all(
      Array.from({ length: total }, (_, i) =>
        addMessage({
          sessionId: '',
          projectId,
          role: 'system',
          content: `message-${i}`,
        })
      )
    );

    const all = await getMessages('', projectId);
    expect(all.length).toBe(total);
    const contents = new Set(all.map((m) => m.content));
    expect(contents.size).toBe(total);
  });

  test('interleaved addMessage + updateMessage on the same project stays consistent', async () => {
    const projectId = crypto.randomUUID();

    // Mirrors the real race: registerTask() awaits updateMessage() while
    // updateTaskPid() fires a second updateMessage() without awaiting it,
    // both targeting the same messages.json around the same time.
    const seeded = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        addMessage({
          sessionId: '',
          projectId,
          role: 'system',
          content: `task-${i}`,
        })
      )
    );

    await Promise.all(
      seeded.map((msg, i) =>
        updateMessage('', msg.id, { taskId: `task-id-${i}`, pid: 1000 + i }, projectId)
      )
    );

    const all = await getMessages('', projectId);
    expect(all.length).toBe(seeded.length);
    for (let i = 0; i < all.length; i++) {
      const msg = all.find((m) => m.content === `task-${i}`);
      expect(msg).toBeDefined();
      expect(msg!.taskId).toBe(`task-id-${i}`);
      expect(msg!.pid).toBe(1000 + i);
    }
  });
});

test.describe('fileLock utility', () => {
  test('withFileLock serializes concurrent read-modify-write so no increments are lost', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-filelock-'));
    const filePath = path.join(dir, 'counter.json');
    await writeJsonAtomic(filePath, { count: 0 });

    const increments = 50;
    await Promise.all(
      Array.from({ length: increments }, () =>
        withFileLock(filePath, async () => {
          const raw = await fs.readFile(filePath, 'utf-8');
          const data = JSON.parse(raw);
          data.count += 1;
          await writeJsonAtomic(filePath, data);
        })
      )
    );

    const final = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    expect(final.count).toBe(increments);

    await fs.rm(dir, { recursive: true, force: true });
  });

  test('writeJsonAtomic never leaves a torn/partial file under concurrent writers', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-atomic-'));
    const filePath = path.join(dir, 'data.json');

    // Alternate large/small payloads so a non-atomic writer (truncate then
    // write, no lock) would likely interleave two writes and leave trailing
    // bytes behind — the exact "Unexpected non-whitespace character after
    // JSON" corruption originally observed in project messages.json.
    const large = { blob: 'x'.repeat(200_000) };
    const small = { blob: 'y' };

    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        writeJsonAtomic(filePath, i % 2 === 0 ? large : small)
      )
    );

    const raw = await fs.readFile(filePath, 'utf-8');
    expect(() => JSON.parse(raw)).not.toThrow();

    await fs.rm(dir, { recursive: true, force: true });
  });

  test('updateJsonFile serializes concurrent read-modify-write and cleans up lock map', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-update-json-'));
    const filePath = path.join(dir, 'state.json');

    const total = 40;
    await Promise.all(
      Array.from({ length: total }, (_, i) =>
        updateJsonFile<Record<string, number>>(filePath, {}, (cur) => {
          cur[`k-${i}`] = i;
          return cur;
        })
      )
    );

    const parsed = JSON.parse(await fs.readFile(filePath, 'utf-8')) as Record<string, number>;
    expect(Object.keys(parsed).length).toBe(total);
    for (let i = 0; i < total; i++) {
      expect(parsed[`k-${i}`]).toBe(i);
    }

    const locks = (process as typeof process & { __arondoFileLocks?: Map<string, Promise<unknown>> }).__arondoFileLocks;
    expect(locks).toBeDefined();
    expect(locks!.has(path.resolve(filePath))).toBe(false);

    await fs.rm(dir, { recursive: true, force: true });
  });

  test('writeLockedFile serializes concurrent string and Buffer writes without leaving temp files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-locked-file-'));
    const textPath = path.join(dir, 'rules.md');
    const binPath = path.join(dir, 'audio.mp3');

    const largeText = 'A'.repeat(120_000);
    const smallText = 'B'.repeat(10);
    const largeBuf = Buffer.alloc(64_000, 0xaa);
    const smallBuf = Buffer.alloc(16, 0xbb);

    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) =>
        writeLockedFile(textPath, i % 2 === 0 ? largeText : smallText)
      ),
      ...Array.from({ length: 20 }, (_, i) =>
        writeLockedFile(binPath, i % 2 === 0 ? largeBuf : smallBuf)
      ),
    ]);

    const finalText = await fs.readFile(textPath, 'utf-8');
    expect(finalText === largeText || finalText === smallText).toBe(true);

    const finalBuf = await fs.readFile(binPath);
    expect(finalBuf.equals(largeBuf) || finalBuf.equals(smallBuf)).toBe(true);

    const entries = await fs.readdir(dir);
    expect(entries.sort()).toEqual(['audio.mp3', 'rules.md']);

    await fs.rm(dir, { recursive: true, force: true });
  });
});

test.describe('runner-manager quota concurrency', () => {
  test('concurrent onQuotaUpdate calls do not corrupt quota.json or drop entries', async () => {
    const configDir = getConfigDir();
    const quotaPath = path.join(configDir, 'autoagent', 'agent', 'quota.json');
    const prevQuota = await fs.readFile(quotaPath, 'utf-8').catch(() => null);
    await fs.rm(quotaPath, { force: true });

    try {
      const total = 40;
      const mgr = runnerManager as unknown as {
        onQuotaUpdate: (runnerId: string, payload: { agent: string; quota: Record<string, unknown> }) => Promise<void>;
      };

      await Promise.all(
        Array.from({ length: total }, (_, i) =>
          mgr.onQuotaUpdate(`concurrency-runner-${i % 4}`, {
            agent: 'codex',
            quota: {
              Account: `acc-${i}`,
              Plan: i % 2 === 0 ? `Plus-${'x'.repeat(200)}` : 'Free',
              WeeklyRemain: 0.9,
            },
          })
        )
      );

      const raw = await fs.readFile(quotaPath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>;
      for (let i = 0; i < total; i++) {
        const plan = i % 2 === 0 ? `Plus-${'x'.repeat(200)}` : 'Free';
        const key = `codex_acc-${i}_${plan}`;
        expect(parsed[key]).toBeDefined();
        expect(parsed[key].Account).toBe(`acc-${i}`);
      }
    } finally {
      if (prevQuota !== null) {
        await fs.mkdir(path.dirname(quotaPath), { recursive: true });
        await fs.writeFile(quotaPath, prevQuota, 'utf-8');
      } else {
        await fs.rm(quotaPath, { force: true });
      }
    }
  });
});
