import test from "node:test";
import assert from "node:assert/strict";
import { buildHeuristicDecision, type AccessibleContext } from "./decision";
import type { GenMemory, GenMessage } from "./store";

function createContext(): AccessibleContext {
  return {
    runners: [
      { id: "r1", name: "devbox", hostname: "devbox", agents: ["opencode"] },
      { id: "r2", name: "cbox", hostname: "cbox", agents: ["opencode"] },
    ],
    projects: [
      {
        id: "p-arondo",
        runnerId: "r1",
        runnerName: "devbox",
        repoPath: "/repo/Arondo",
        folderName: "Arondo",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "p-switch-devbox",
        runnerId: "r1",
        runnerName: "devbox",
        repoPath: "/repo/devbox/Switch",
        folderName: "Switch",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "p-switch-cbox",
        runnerId: "r2",
        runnerName: "cbox",
        repoPath: "/repo/cbox/Switch",
        folderName: "Switch",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  };
}

function emptyMemory(overrides: Partial<GenMemory> = {}): GenMemory {
  return {
    summary: "",
    facts: [],
    compactedMessageCount: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("buildHeuristicDecision continues recent project even when sub-agent reply mentions Project", () => {
  const ctx = createContext();
  const now = new Date().toISOString();
  const followUp = "先写一个 test case 暴露这个问题";

  for (const kind of ["sub_agent_result", undefined] as const) {
    const recentMessages: GenMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "Arondo 项目在 sidebar 选择 filter，然后进入 admin settings，再返回，之前选择的 filter 会消失。",
        createdAt: now,
      },
      {
        id: "g1",
        role: "gen",
        kind: "sub_agent_status",
        content: "Starting a Sub Agent in Project `Arondo`.",
        createdAt: now,
        subAgent: {
          subSessionId: "gen-sub-1",
          runnerId: "r1",
          runnerName: "devbox",
          repoPath: "/repo/Arondo",
          noProject: false,
          agentType: "opencode",
          status: "done",
          prompt: "Arondo 项目...",
          startedAt: now,
          completedAt: now,
        },
      },
      {
        id: "g2",
        role: "gen",
        ...(kind ? { kind } : {}),
        content: "まず日本語で言い換えます。Arondo プロジェクトの All Projects 設定を確認しました。",
        createdAt: now,
      },
      {
        id: "u2",
        role: "user",
        content: followUp,
        createdAt: now,
      },
    ];

    const decision = buildHeuristicDecision(followUp, ctx, emptyMemory(), recentMessages);
    assert.equal(decision.action, "delegate_agent");
    assert.equal(decision.projectId, "p-arondo");
    assert.equal(decision.repoPath, "/repo/Arondo");
    assert.equal(decision.continuePreviousSession, true);
    assert.equal(decision.subAgentPrompt, followUp);
  }
});

test("buildHeuristicDecision handles ask_user clarification flow without false positives", () => {
  const ctx = createContext();
  const now = new Date().toISOString();

  const recentMessagesWithoutTarget: GenMessage[] = [
    { id: "u1", role: "user", content: "Check the sidebar bug", createdAt: now },
    {
      id: "g1",
      role: "gen",
      kind: "ask_user",
      content: "Please tell me which repository to inspect.",
      createdAt: now,
    },
    { id: "u2", role: "user", content: "the one with sidebar", createdAt: now },
  ];

  const stillAmbiguous = buildHeuristicDecision(
    "the one with sidebar",
    ctx,
    emptyMemory({ lastRunnerId: "r1", lastRepoPath: "/repo/Arondo" }),
    recentMessagesWithoutTarget,
  );
  assert.equal(stillAmbiguous.action, "ask_user");

  const clarifiedMessages: GenMessage[] = [
    ...recentMessagesWithoutTarget.slice(0, 2),
    { id: "u2", role: "user", content: "Arondo", createdAt: now },
  ];
  const clarified = buildHeuristicDecision(
    "Arondo",
    ctx,
    emptyMemory(),
    clarifiedMessages,
  );
  assert.equal(clarified.action, "delegate_agent");
  assert.equal(clarified.projectId, "p-arondo");
  assert.equal(clarified.continuePreviousSession, false);
  assert.match(clarified.subAgentPrompt ?? "", /Check the sidebar bug/);
  assert.match(clarified.subAgentPrompt ?? "", /Target clarification: Arondo/);
});

test("buildHeuristicDecision narrows or disambiguates when multiple projects match by name", () => {
  const ctx = createContext();
  const now = new Date().toISOString();
  const prompt = "Check Switch build errors";
  const msgs: GenMessage[] = [{ id: "u1", role: "user", content: prompt, createdAt: now }];

  const ambiguous = buildHeuristicDecision(prompt, ctx, emptyMemory(), msgs);
  assert.equal(ambiguous.action, "ask_user");
  assert.match(ambiguous.messageToUser, /Multiple matching Projects/);
  assert.match(ambiguous.messageToUser, /devbox/);
  assert.match(ambiguous.messageToUser, /cbox/);
  assert.doesNotMatch(ambiguous.messageToUser, /Arondo/);

  const disambiguated = buildHeuristicDecision(
    prompt,
    ctx,
    emptyMemory({ lastRunnerId: "r2", lastRepoPath: "/repo/cbox/Switch" }),
    msgs,
  );
  assert.equal(disambiguated.action, "delegate_agent");
  assert.equal(disambiguated.projectId, "p-switch-cbox");
  assert.equal(disambiguated.runnerId, "r2");
});

test("buildHeuristicDecision falls back to memory lastRepoPath when recentMessages has no subAgent", () => {
  const ctx = createContext();
  const now = new Date().toISOString();
  const prompt = "Run the unit tests";
  const msgs: GenMessage[] = [{ id: "u1", role: "user", content: prompt, createdAt: now }];

  const decision = buildHeuristicDecision(
    prompt,
    ctx,
    emptyMemory({ lastRunnerId: "r1", lastRepoPath: "/repo/Arondo" }),
    msgs,
  );
  assert.equal(decision.action, "delegate_agent");
  assert.equal(decision.projectId, "p-arondo");
  assert.equal(decision.continuePreviousSession, false);
});
