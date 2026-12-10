import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { setupRunner, teardownRunner } from './resume/resume.helper';

const AUTH_HEADERS = { 'x-arondo-token': 'test-token-123456' };

test.describe('Script history validation', () => {
  test('drops commands whose paths or executables are invalid', async ({ request }) => {
    const mockBinDir = path.resolve(__dirname, '../mocks/bin/claude');
    const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arondo-script-validation-repo-'));
    execFileSync('git', ['init'], { cwd: repoDir });

    const { runnerProcess, runnerId } = await setupRunner(request, 'script-validation-runner', mockBinDir);

    let sessionId = '';
    try {
      const createRes = await request.post('/api/sessions', {
        headers: AUTH_HEADERS,
        data: {
          prompt: '',
          repoPath: repoDir,
          runnerId,
          agentType: 'claude',
        },
      });
      expect(createRes.status()).toBe(201);
      const session = await createRes.json();
      sessionId = session.id;
      expect(session.projectId).toBeTruthy();

      await fs.writeFile(path.join(repoDir, 'ok.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
      await fs.writeFile(path.join(repoDir, 'bad.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o644 });

      const history = {
        './ok.sh': 10,
        './bad.sh': 9,
        './missing.sh': 8,
        'echo hello': 7,
        'arondo-definitely-not-a-real-command': 6,
        'cd .': 5,
        'arbitrary && compound': 4,
        'sh -c true': 3,
        './ok.sh --flag': 2,
      };
      const configDir = process.env.ARONDO_CONFIG_DIR
        ? path.resolve(process.env.ARONDO_CONFIG_DIR)
        : path.join(process.cwd(), 'data');
      const projectDir = path.join(configDir, 'projects', session.projectId);
      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(path.join(projectDir, 'script-history.json'), JSON.stringify(history));

      const plainRes = await request.get(`/api/projects/${session.projectId}/script-history`, {
        headers: AUTH_HEADERS,
      });
      expect(plainRes.status()).toBe(200);
      expect(Object.keys(await plainRes.json())).toHaveLength(Object.keys(history).length);

      const validatedRes = await request.get(
        `/api/projects/${session.projectId}/script-history?validate=1&limit=8`,
        { headers: AUTH_HEADERS },
      );
      expect(validatedRes.status()).toBe(200);
      const validated = await validatedRes.json();

      expect(validated['./ok.sh']).toBe(10);
      expect(validated['./ok.sh --flag']).toBe(2);
      expect(validated['echo hello']).toBe(7);
      expect(validated['cd .']).toBe(5);
      expect(validated['arbitrary && compound']).toBe(4);
      expect(validated['sh -c true']).toBe(3);

      expect(validated['./bad.sh']).toBeUndefined();
      expect(validated['./missing.sh']).toBeUndefined();
      expect(validated['arondo-definitely-not-a-real-command']).toBeUndefined();
    } finally {
      if (sessionId) {
        await request.delete(`/api/sessions/${sessionId}`, { headers: AUTH_HEADERS });
      }
      await teardownRunner(runnerProcess);
      await fs.rm(repoDir, { recursive: true, force: true });
    }
  });
});
