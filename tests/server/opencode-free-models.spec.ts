import { test, expect } from '@playwright/test';
import { getDefaultAgentModels, getOpencodeModelGroups } from '../../lib/agentModels';

test('contributor models stay commented out by default', () => {
  const config = getDefaultAgentModels();
  expect(config.opencode?.freeModels?.some(
    (line) => line.includes('# opencode-go/iceman-contributor-free')
      && line.includes('Allow paid endpoints that train on request data'),
  )).toBe(true);
  expect(config.opencode?.freeModels?.some(
    (line) => line.includes('# opencode-go/beam-contributor')
      && line.includes('Allow paid endpoints that train on request data'),
  )).toBe(true);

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
