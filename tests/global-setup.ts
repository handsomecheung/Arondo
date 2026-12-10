import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { execSync } from 'child_process';
import os from 'os';

function hashToken(token: string): string {
  return `sha256:${crypto.createHash('sha256').update(token, 'utf8').digest('hex')}`;
}

function makeClientEntry(token: string, uuid: string, name: string, type: 'admin' | 'user') {
  return {
    tokenHash: hashToken(token),
    tokenPrefix: token.slice(0, 3),
    uuid,
    name,
    type,
  };
}

function makeRunnerEntry(id: string, token: string, name: string) {
  return {
    id,
    tokenHash: hashToken(token),
    tokenPrefix: token.slice(0, 3),
    name,
    createdAt: Date.now(),
    boundRunnerId: null,
  };
}

async function globalSetup() {
  const testConfigDir = path.join(os.tmpdir(), 'arondo-test-config');
  
  // Ensure config dir exists
  await fs.mkdir(testConfigDir, { recursive: true });

  // Setup test tokens
  const tokens = {
    clients: [
      makeClientEntry('test-token-123456', 'test-uuid-1111-2222-3333', 'Test Admin User', 'admin'),
      makeClientEntry('test-user-token-7890', 'test-uuid-4444-5555-6666', 'Test Regular User', 'user'),
    ],
    // Each test spec spawns its own Go runner process, and a runner token
    // locks to the first runner identity that registers with it and lends
    // it this display name — so every spec needs its own dedicated token.
    runners: [
      makeRunnerEntry('test-runner-token-id-1', 'test-runner-token-xyz', 'Test Runner'),
      makeRunnerEntry('test-runner-token-id-2', 'test-runner-token-fs', 'Test FS Runner'),
      makeRunnerEntry('test-runner-token-id-3', 'test-runner-token-git', 'Test Git Runner'),
      makeRunnerEntry('test-runner-token-id-4', 'test-runner-token-exec', 'Test Exec Runner'),
      makeRunnerEntry('test-runner-token-id-5', 'test-runner-token-sessions', 'Test Sessions Runner'),
      makeRunnerEntry('test-runner-token-id-6', 'test-runner-token-temp-dir', 'Test Temp Dir Runner'),
    ]
  };

  await fs.writeFile(
    path.join(testConfigDir, 'arondo.json'),
    JSON.stringify(tokens, null, 2),
    'utf-8'
  );

  console.log('Building Go runner...');
  try {
    execSync('bash ./build.sh', {
      stdio: 'inherit',
      cwd: path.resolve(__dirname, '../runner'),
    });
    console.log('Go runner built successfully.');
  } catch (err) {
    console.error('Failed to build Go runner:', err);
    throw err;
  }
}

export default globalSetup;
