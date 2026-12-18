import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { resolveAgentType } from '../../lib/agents';
import { getEffectiveModel, getEffortChoices, getFamilyDefaultModel, modelFamilyOf } from '../../lib/model-effort';
import { getDefaultAgentModels } from '../../lib/agentModels';
import { getModelOptionsForAgent } from '../../lib/autoagent';

test.describe('New Session Model Select UI & Logic', () => {
  test('Codex defaults and Auto fallback expose the current model list in order', () => {
    const config = getDefaultAgentModels();
    const expected = [
      'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra',
      'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna',
    ];
    expect(config.codex.defaultModel).toBe('gpt-6.2-sol');
    expect(getModelOptionsForAgent('codex', undefined, config).map((option) => option.model)).toEqual(expected);
    config.codex.availableModels = [];
    expect(getModelOptionsForAgent('codex', undefined, config).map((option) => option.model)).toEqual(expected);
  });

  test('SessionView renders Model dropdown with 3 groups for agy, correct models for claude/codex, includes OpenCode, and hides for auto', () => {
    const scriptPath = path.resolve(__dirname, '../helpers/renderModelSelectHelper.ts');
    const output = execFileSync('npx', ['tsx', scriptPath], {
      cwd: path.resolve(__dirname, '../..'),
      encoding: 'utf-8',
    });

    const result = JSON.parse(output.trim());

    // 1. Antigravity CLI
    expect(result.agy.hasModelRow).toBe(true);
    expect(result.agy.hasTrigger).toBe(true);
    expect(result.agy.hasGeminiGroup).toBe(true);
    expect(result.agy.hasAnthropicGroup).toBe(true);
    expect(result.agy.hasGeminiModel).toBe(true);
    expect(result.agy.hasClaudeModel).toBe(true);
    expect(result.agy.excludesArgonModel).toBe(true);
    expect(result.agy.hasGptOssModel).toBe(true);
    expect(result.agy.hasInlineCommentExcluded).toBe(true);
    expect(result.agy.hasVariantInModelList).toBe(false);
    expect(result.agy.effort).toEqual([
      { label: 'Auto', selected: false },
      { label: 'Low', selected: false },
      { label: 'Medium', selected: true },
      { label: 'High', selected: false },
    ]);
    expect(result.agy.effortWithoutModel).toEqual([
      { label: 'Auto', selected: true },
      { label: 'Low', selected: false },
      { label: 'Medium', selected: false },
      { label: 'High', selected: false },
      { label: 'XHigh', selected: false },
    ]);

    // 2. Claude Code
    expect(result.claude.hasModelRow).toBe(true);
    expect(result.claude.hasOpus).toBe(true);
    expect(result.claude.hasSonnet).toBe(true);
    expect(result.claude.hasHaiku).toBe(true);
    expect(result.claude.excludesAgyModels).toBe(true);

    // 3. Codex
    expect(result.codex.hasModelRow).toBe(true);
    expect(result.codex.hasTerra).toBe(true);
    expect(result.codex.hasAstra).toBe(true);
    expect(result.codex.excludesOldModels).toBe(true);
    expect(result.codex.hasSol).toBe(true);

    // 4. Auto & OpenCode
    expect(result.auto.hasModelRow).toBe(false);
    expect(result.opencode.hasModelRow).toBe(true);
    expect(result.opencode.hasFreeGroup).toBe(true);
    expect(result.opencode.hasRestrictedContributor).toBe(false);
    expect(result.opencode.hasBigPickle).toBe(true);

    // 5. Effort row under Model
    expect(result.effort.claude).toEqual([
      { label: 'Auto', selected: true },
      { label: 'low', selected: false },
      { label: 'medium', selected: false },
      { label: 'high', selected: false },
      { label: 'xhigh', selected: false },
      { label: 'max', selected: false },
    ]);
    expect(result.effort.opencode).toEqual([
      { label: 'Auto', selected: true },
      { label: 'none', selected: false },
      { label: 'thinking', selected: false },
    ]);

    // 6. Session header dropdown lists agents only; model and effort live in the popup
    expect(result.effort.headerHasMinimaxFamily).toBe(false);
    expect(result.effort.header).toEqual([]);
    expect(result.effort.headerAgentRows).toEqual(['Auto', 'Claude Code', 'Antigravity CLI', 'OpenCode', 'Codex', 'Pi']);
  });

  test('effort choices split model names and default to Auto for Antigravity', () => {
    expect(modelFamilyOf('antigravity', 'Gemini 4 Carbon (High)')).toBe('Gemini 4 Carbon');
    expect(getFamilyDefaultModel('antigravity', 'Gemini 4 Carbon')).toBe('Gemini 4 Carbon');
    expect(getFamilyDefaultModel('antigravity', 'GPT-OSS 120B')).toBe('GPT-OSS 120B (Medium)');
    expect(getFamilyDefaultModel('claude', 'opus')).toBe('opus');
    expect(getEffectiveModel('claude', undefined)).toBe('opus');
    expect(getEffectiveModel('codex', '')).toBe('gpt-6.2-sol');
    expect(getEffectiveModel('antigravity', undefined)).toBe('Gemini 4 Hydrogen');
    expect(getEffectiveModel('claude', 'sonnet high')).toBe('sonnet high');
    expect(getEffectiveModel('auto', undefined)).toBe('');
    expect(getEffortChoices('antigravity', 'GPT-OSS 120B (Medium)')).toHaveLength(1);
    expect(getEffortChoices('opencode', 'opencode-go/minimax-m3#thinking').map((c: { model: string }) => c.model))
      .toEqual(['opencode-go/minimax-m3', 'opencode-go/minimax-m3#none', 'opencode-go/minimax-m3#thinking']);
    expect(getEffortChoices('codex', 'gpt-6-sol high').map((c: { model: string }) => c.model).slice(0, 2))
      .toEqual(['gpt-6-sol', 'gpt-6-sol low']);
  });

  test('selecting an effort keeps the same family and choices for every agent', () => {
    for (const [agent, model] of [
      ['claude', 'opus'],
      ['codex', 'gpt-6-sol'],
      ['pi', 'litellm/balanced-model'],
      ['opencode', 'opencode-go/minimax-m3'],
      ['antigravity', 'Gemini 4 Carbon (Medium)'],
    ] as const) {
      const choices = getEffortChoices(agent, model);
      expect(choices.length).toBeGreaterThan(1);
      for (const choice of choices) {
        expect(modelFamilyOf(agent, choice.model)).toBe(modelFamilyOf(agent, model));
        expect(getEffortChoices(agent, choice.model)).toEqual(choices);
      }
    }
  });

  test('explicitly configured effort options work for custom model families', () => {
    const config = getDefaultAgentModels();
    for (const agent of ['claude', 'codex', 'pi'] as const) {
      config[agent] = { defaultModel: 'custom-model high', availableModels: ['custom-model low', 'custom-model high # Expensive'] };
      const model = getEffectiveModel(agent, undefined, config);
      expect(getEffortChoices(agent, model, config)).toEqual([
        { label: 'Auto', model: 'custom-model' },
        { label: 'low', model: 'custom-model low' },
        { label: 'high', model: 'custom-model high' },
      ]);
    }
  });

  test('colored quota bars appear in agent options and Antigravity model group headers', () => {
    const output = execFileSync('npx', ['tsx', path.resolve(__dirname, '../helpers/renderModelQuotaHelper.ts')], {
      cwd: path.resolve(__dirname, '../..'), encoding: 'utf-8',
    });
    const result = JSON.parse(output.trim());
    const option = (group: string[], model: string) => group.find((row) => row.includes(model));
    expect(result.agy.every((row: string) => !row.includes('%') && !row.includes('quota'))).toBe(true);
    expect(result.agyGroups).toHaveLength(2);
    expect(result.opencodeGroups).toHaveLength(2);
    expect(result.opencodeGroups[0]).toContain('hour: 80% week: 70% month: 60%');
    expect(result.opencodeGroups[1]).toBe('Free');
    expect(result.opencodeFreeGroups).toEqual(['Free']);
    expect(result.opencodeFree.includes('opencode/big-pickle')).toBe(true);
    expect(result.opencodeFree.includes('opencode-go/iceman-contributor-free')).toBe(false);
    expect(result.opencodeFree.includes('opencode-go/minimax-m3')).toBe(false);
    expect(result.opencodeFree.filter((m: string) => m !== 'Default').every((m: string) => m.startsWith('opencode/'))).toBe(true);
    expect(option(result.agyGroups, 'Gemini ')).toContain('hour: 81% week: 62%');
    expect(option(result.agyGroups, 'Anthropic &amp; Other')).toContain('hour: 0% week: 19%');
    expect(option(result.agents, 'Antigravity CLI')).toContain('Gemini hour: 81% week: 62%');
    expect(option(result.agents, 'Antigravity CLI')).toContain('Anthropic &amp; Other hour: 0% week: 19%');
    expect(option(result.agents, 'Claude Code')).toContain('hour: 75% week: 32%');
    expect(option(result.agents, 'Codex')).toContain('hour: 91% week: 55%');
    expect(option(result.agents, 'Auto')).not.toContain('%');
    expect(option(result.agents, 'OpenCode')).toContain('hour: 80% week: 70% month: 60%');
    expect(result.singleAgent).toHaveLength(1);
    expect(result.singleAgent[0]).toContain('Claude Code');
    expect(result.claude.every((row: string) => !row.includes('%') && !row.includes('quota'))).toBe(true);
    expect(result.codex.every((row: string) => !row.includes('%') && !row.includes('quota'))).toBe(true);
    expect(result.unknown.every((row: string) => row.includes('Quota unavailable'))).toBe(true);
    expect(result.partial.every((row: string) => row.includes('week: 0%') && !row.includes('hour:'))).toBe(true);
    expect(result.apiKey.every((row: string) => row.includes('API key billing · Quota unavailable') && !row.includes('80%'))).toBe(true);
    expect(result.bars.gemini.map((bar: { percent: number }) => bar.percent)).toEqual([81, 62]);
    expect(result.bars.other.map((bar: { percent: number }) => bar.percent)).toEqual([0, 19]);
    expect(result.bars.gemini[1].style).toContain('hsl(120 70% 42%)');
    expect(result.bars.other[1].style).toContain('hsl(0 70% 42%)');
    expect(result.bars.other[0].style).toContain('width:0%');
    expect(result.bars.noReset[0].style).toContain('var(--text-muted)');
    expect(result.bars.unknown).toEqual([]);
    expect(result.bars.apiKey).toEqual([]);
    expect(result.loading.every((row: string) => row.includes('Loading quota'))).toBe(true);
  });

  test('resolveAgentType respects custom model option when provided', async () => {
    const agyResolved = await resolveAgentType('antigravity', [], {
      model: 'Gemini 4 Hydrogen (High)',
    });
    expect(agyResolved.agentType).toBe('antigravity');
    expect(agyResolved.model).toBe('Gemini 4 Hydrogen (High)');

    const claudeResolved = await resolveAgentType('claude', [], {
      model: 'haiku',
    });
    expect(claudeResolved.agentType).toBe('claude');
    expect(claudeResolved.model).toBe('haiku');

    const codexResolved = await resolveAgentType('codex', [], {
      model: 'gpt-6-sol',
    });
    expect(codexResolved.agentType).toBe('codex');
    expect(codexResolved.model).toBe('gpt-6-sol');

    expect(await resolveAgentType('claude', [], { model: 'opus high' })).toMatchObject({ model: 'opus', effort: 'high' });
    expect(await resolveAgentType('pi', [], { model: 'litellm/balanced-model medium' })).toMatchObject({ model: 'litellm/balanced-model', effort: 'medium' });
    expect(await resolveAgentType('antigravity', [], { model: 'Gemini 4 Carbon (High)' })).toMatchObject({ model: 'Gemini 4 Carbon (High)', effort: undefined });
  });

  test('resolveAgentType always uses configured defaultModel and only omits model when defaultModel is empty', async ({ request }) => {
    const headers = { 'x-arondo-token': 'test-token-123456' };
    const before = await (await request.get('/api/settings', { headers })).json();
    try {
      // 1. With default config, lockedAgent without explicit model falls back to configured defaultModel
      await expect(resolveAgentType('auto', ['claude'], {
        lockedAgent: { agentType: 'claude' },
      })).resolves.toMatchObject({ agentType: 'claude', model: 'opus' });
      await expect(resolveAgentType('auto', ['agy'], {
        lockedAgent: { agentType: 'antigravity', agyQuotaGroup: 'other' },
      })).resolves.toMatchObject({ agentType: 'antigravity', model: 'Claude Sonnet 5.5 (Medium)' });
      await expect(resolveAgentType('auto', ['codex'], {
        lockedAgent: { agentType: 'codex' },
      })).resolves.toMatchObject({ agentType: 'codex', model: 'gpt-6.2-sol' });

      // 2. When defaultModel is cleared to empty string in Admin Settings, model is undefined in both direct and auto mode
      const clearRes = await request.post('/api/settings', {
        headers,
        data: {
          agentModels: {
            antigravity: {
              gemini: { defaultModel: '', availableModels: ['Gemini 4 Hydrogen (High)'] },
              other: { defaultModel: '', availableModels: ['Claude Sonnet 5.5 (Medium)'] },
            },
            claude: { defaultModel: '', availableModels: ['opus', 'sonnet'] },
            codex: { defaultModel: '', availableModels: ['gpt-6-sol'] },
            opencode: { defaultModel: '', availableModels: ['opencode-go/minimax-m3'] },
          },
        },
      });
      expect(clearRes.ok()).toBeTruthy();

      expect((await resolveAgentType('antigravity', ['agy'])).model).toBeUndefined();
      expect((await resolveAgentType('claude', ['claude'])).model).toBeUndefined();
      expect((await resolveAgentType('codex', ['codex'])).model).toBeUndefined();
      expect((await resolveAgentType('opencode', ['opencode'])).model).toBeUndefined();

      expect((await resolveAgentType('auto', ['agy']))?.model).toBeUndefined();
      expect((await resolveAgentType('auto', ['claude']))?.model).toBeUndefined();
      expect((await resolveAgentType('auto', ['codex']))?.model).toBeUndefined();
      expect((await resolveAgentType('auto', ['claude'], { lockedAgent: { agentType: 'claude' } }))?.model).toBeUndefined();
    } finally {
      await request.post('/api/settings', { headers, data: { agentModels: before.agentModels } });
    }
  });

  test('resolveAgentType falls back to defaultModel when configured model is removed from availableModels', async ({ request }) => {
    const headers = { 'x-arondo-token': 'test-token-123456' };
    const before = await (await request.get('/api/settings', { headers })).json();
    const quotaPath = path.join(process.env.ARONDO_CONFIG_DIR!, 'autoagent', 'agent', 'quota.json');
    const prevQuota = await fs.readFile(quotaPath, 'utf-8').catch(() => null);
    await fs.rm(quotaPath, { force: true });
    try {
      const updateRes = await request.post('/api/settings', {
        headers,
        data: {
          agentModels: {
            antigravity: {
              gemini: { defaultModel: 'Gemini 4 Hydrogen (Medium)', availableModels: ['Gemini 4 Hydrogen (Medium)', 'Gemini 4 Hydrogen (High)'] },
              other: { defaultModel: 'Claude Sonnet 5.5 (Medium)', availableModels: ['Claude Sonnet 5.5 (Medium)'] },
            },
            claude: { defaultModel: 'sonnet', availableModels: ['sonnet', 'opus'] },
            codex: { defaultModel: 'gpt-6.1-sol', availableModels: ['gpt-6.1-sol'] },
            opencode: { defaultModel: 'opencode-go/glm-5.3', availableModels: ['opencode-go/glm-5.3'] },
          },
        },
      });
      expect(updateRes.ok()).toBeTruthy();

      // Removed Antigravity Gemini model falls back to Gemini default
      await expect(resolveAgentType('antigravity', ['agy'], {
        model: 'Gemini 3.8 Flash (Medium)',
      })).resolves.toMatchObject({ agentType: 'antigravity', model: 'Gemini 4 Hydrogen (Medium)' });

      // Removed Antigravity Other model falls back to Other default
      await expect(resolveAgentType('antigravity', ['agy'], {
        model: 'Claude Opus 5.5 (Medium)',
      })).resolves.toMatchObject({ agentType: 'antigravity', model: 'Claude Sonnet 5.5 (Medium)' });

      // Removed model with explicit effort or variant also falls back to default
      await expect(resolveAgentType('claude', ['claude'], {
        model: 'haiku high',
      })).resolves.toMatchObject({ agentType: 'claude', model: 'sonnet' });
      await expect(resolveAgentType('codex', ['codex'], {
        model: 'gpt-6-sol',
      })).resolves.toMatchObject({ agentType: 'codex', model: 'gpt-6.1-sol' });
      await expect(resolveAgentType('opencode', ['opencode'], {
        model: 'opencode-go/minimax-m3#thinking',
      })).resolves.toMatchObject({ agentType: 'opencode', model: 'opencode-go/glm-5.3' });

      // Auto mode lockedAgent with removed model falls back to defaultModel
      await expect(resolveAgentType('auto', ['agy'], {
        lockedAgent: { agentType: 'antigravity', model: 'Gemini 3.8 Flash (Medium)', agyQuotaGroup: 'gemini' },
      })).resolves.toMatchObject({ agentType: 'antigravity', model: 'Gemini 4 Hydrogen (Medium)' });
    } finally {
      if (prevQuota !== null) {
        await fs.mkdir(path.dirname(quotaPath), { recursive: true });
        await fs.writeFile(quotaPath, prevQuota);
      } else {
        await fs.rm(quotaPath, { force: true });
      }
      await request.post('/api/settings', { headers, data: { agentModels: before.agentModels } });
    }
  });
});
