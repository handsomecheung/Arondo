import test from "node:test";
import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import { runnerManager } from "../runner-manager";
import { createGenRunnerTools } from "./tools";
import { decideGenAction, type AccessibleContext } from "./decision";
import type { GenMemory } from "./store";

const mockCtx: AccessibleContext = {
  runners: [
    {
      id: "runner-1",
      name: "Devbox",
      hostname: "devbox.local",
      agents: ["claude", "codex"],
    },
  ],
  projects: [
    {
      id: "proj-1",
      runnerId: "runner-1",
      repoPath: "/home/user/app",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      folderName: "app",
      runnerName: "Devbox",
    },
  ],
};

const emptyMemory: GenMemory = {
  summary: "",
  facts: [],
  compactedMessageCount: 0,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const mockUsage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

async function execTool<INPUT>(
  t: { execute: (input: INPUT, opts: { toolCallId: string; messages: never[]; context: Record<string, never> }) => PromiseLike<Record<string, unknown> | AsyncIterable<Record<string, unknown>>> | Record<string, unknown> | AsyncIterable<Record<string, unknown>> },
  input: INPUT,
): Promise<Record<string, unknown>> {
  const res = await t.execute(input, { toolCallId: "tc", messages: [], context: {} });
  if (Symbol.asyncIterator in Object(res)) {
    throw new Error("Unexpected AsyncIterable tool result");
  }
  return res as Record<string, unknown>;
}

test("Gen runner tools enforce runner access control", async (t) => {
  let called = false;
  t.mock.method(runnerManager, "sendRequest", async () => {
    called = true;
    return {};
  });

  const tools = createGenRunnerTools(mockCtx);
  const res = await execTool(tools.read_file, {
    runnerId: "unauthorized-runner",
    path: "/etc/passwd",
  });

  assert.equal(called, false);
  assert.match(String(res.error), /not connected or not accessible/i);
});

test("Gen runner tools support list_files, read_file (new + legacy), search_code fallback, and git tools", async (t) => {
  t.mock.method(runnerManager, "sendRequest", async (_runnerId: string, method: string, payload: any) => {
    if (method === "fs.list") {
      return {
        ok: true,
        currentPath: payload.path,
        parentPath: "/home/user",
        entries: Array.from({ length: 205 }, (_, i) => ({
          name: `file-${i}.ts`,
          path: `${payload.path}/file-${i}.ts`,
          isDir: false,
        })),
      };
    }
    if (method === "fs.read") {
      if (payload.path.endsWith("legacy.txt")) {
        return {
          ok: true,
          path: payload.path,
          content: "a\nb\nc\nd\n",
          hasMore: false,
        };
      }
      if (payload.path.endsWith("binary.dat")) {
        return {
          ok: true,
          path: payload.path,
          content: "abc\0def",
          hasMore: false,
        };
      }
      return {
        ok: true,
        path: payload.path,
        content: "export const x = 1;\nexport const y = 2;",
        startLine: 10,
        endLine: 11,
        totalLines: 50,
        hasMore: true,
      };
    }
    if (method === "fs.search") {
      throw new Error("unknown method: fs.search");
    }
    if (method === "git.status") {
      return {
        ok: true,
        isGitRepo: true,
        hasChanges: true,
        branch: "main",
        statusText: "M src/index.ts",
      };
    }
    if (method === "git.diff") {
      return {
        ok: true,
        hasChanges: true,
        diff: "x".repeat(25_000),
      };
    }
    if (method === "git.log") {
      return {
        ok: true,
        commits: [{ hash: "abc123", author: "Dev", email: "dev@example.com", date: "2026-01-01", subject: "init", tags: ["v0.4.0"] }],
      };
    }
    if (method === "git.tag") {
      return {
        ok: true,
        isGitRepo: true,
        tags: ["v0.4.0", "v0.3.5", "nami/v0.3.5"],
        total: 19,
        truncated: true,
      };
    }
    throw new Error(`unexpected method: ${method}`);
  });

  const tools = createGenRunnerTools(mockCtx);

  const listRes = await execTool(tools.list_files, { runnerId: "runner-1", path: "/home/user/app" });
  assert.equal(listRes.totalEntries, 205);
  assert.equal(listRes.truncated, true);
  assert.equal((listRes.entries as unknown[]).length, 200);

  const readNew = await execTool(tools.read_file, {
    runnerId: "runner-1",
    path: "/home/user/app/src/index.ts",
    startLine: 10,
    endLine: 11,
  });
  assert.equal(readNew.totalLines, 50);
  assert.equal(readNew.content, "10: export const x = 1;\n11: export const y = 2;");

  const readLegacy = await execTool(tools.read_file, {
    runnerId: "runner-1",
    path: "/home/user/app/legacy.txt",
    startLine: 2,
    endLine: 3,
  });
  assert.equal(readLegacy.content, "2: b\n3: c");

  const readBinary = await execTool(tools.read_file, {
    runnerId: "runner-1",
    path: "/home/user/app/binary.dat",
  });
  assert.match(String(readBinary.error), /binary/i);

  const searchRes = await execTool(tools.search_code, {
    runnerId: "runner-1",
    path: "/home/user/app",
    query: "hello",
  });
  assert.match(String(searchRes.error), /not supported by this Runner version/i);

  const statusRes = await execTool(tools.git_status, {
    runnerId: "runner-1",
    repoPath: "/home/user/app",
  });
  assert.equal(statusRes.branch, "main");
  assert.equal(statusRes.statusText, "M src/index.ts");

  const diffRes = await execTool(tools.git_diff, {
    runnerId: "runner-1",
    repoPath: "/home/user/app",
  });
  assert.equal(diffRes.truncated, true);
  assert.match(String(diffRes.diff), /diff truncated at 24000 characters/);

  const logRes = await execTool(tools.git_log, {
    runnerId: "runner-1",
    repoPath: "/home/user/app",
  });
  assert.equal((logRes.commits as unknown[]).length, 1);
  assert.deepEqual((logRes.commits as Array<{ tags?: string[] }>)[0].tags, ["v0.4.0"]);

  const tagRes = await execTool(tools.git_tag, {
    runnerId: "runner-1",
    repoPath: "/home/user/app",
  });
  assert.equal(tagRes.totalTags, 19);
  assert.equal(tagRes.truncated, true);
  assert.deepEqual(tagRes.tags, ["v0.4.0", "v0.3.5", "nami/v0.3.5"]);
});

test("Gen runner tools record which tools were called", async (t) => {
  t.mock.method(runnerManager, "sendRequest", async () => ({
    ok: true,
    tags: ["v1.0.0"],
    total: 1,
  }));

  const called: string[] = [];
  const tools = createGenRunnerTools(mockCtx, (name) => called.push(name));

  await execTool(tools.git_tag, { runnerId: "runner-1", repoPath: "/home/user/app" });

  assert.deepEqual(called, ["git_tag"]);
});

test("Gen git_tag tool tells the model to delegate when the Runner is too old", async (t) => {
  t.mock.method(runnerManager, "sendRequest", async () => {
    throw new Error("unknown method: git.tag");
  });

  const tools = createGenRunnerTools(mockCtx);
  const res = await execTool(tools.git_tag, {
    runnerId: "runner-1",
    repoPath: "/home/user/app",
  });

  assert.match(String(res.error), /not supported by this Runner version/i);
  assert.match(String(res.error), /delegate/i);
});

test("decideGenAction runs multi-step read-only inspection before submitting decision", async (t) => {
  t.mock.method(runnerManager, "sendRequest", async (_runnerId: string, method: string, payload: any) => {
    if (method === "fs.read") {
      return {
        ok: true,
        path: payload.path,
        content: '{"name": "app", "scripts": {"test": "vitest run"}}',
        startLine: 1,
        endLine: 1,
        totalLines: 1,
        hasMore: false,
      };
    }
    return { ok: true };
  });

  let step = 0;
  const mockModel = new MockLanguageModelV4({
    doGenerate: async (callOptions) => {
      step++;
      if (step === 1) {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-read-pkg",
              toolName: "read_file",
              input: JSON.stringify({
                runnerId: "runner-1",
                path: "/home/user/app/package.json",
              }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage: mockUsage,
          warnings: [],
        };
      }

      const serializedPrompt = JSON.stringify(callOptions.prompt);
      assert.match(serializedPrompt, /vitest run/);

      return {
        content: [
          {
            type: "tool-call",
            toolCallId: "call-submit",
            toolName: "submit_decision",
            input: JSON.stringify({
              action: "delegate_agent",
              messageToUser: "Starting Sub Agent in app after checking package.json.",
              noProject: false,
              projectId: "proj-1",
              runnerId: "runner-1",
              repoPath: "/home/user/app",
              continuePreviousSession: false,
              subAgentPrompt: "Fix the failing tests using `vitest run` in /home/user/app.",
            }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: mockUsage,
        warnings: [],
      };
    },
  });

  const decision = await decideGenAction(
    "Fix the failing tests in app",
    mockCtx,
    emptyMemory,
    [],
    { model: mockModel },
  );

  assert.equal(step, 2);
  assert.equal(decision.action, "delegate_agent");
  assert.equal(decision.projectId, "proj-1");
  assert.match(decision.subAgentPrompt || "", /vitest run/);
});

test("decideGenAction forces submit_decision on the final step when step budget is reached", async (t) => {
  t.mock.method(runnerManager, "sendRequest", async () => ({
    ok: true,
    currentPath: "/home/user/app",
    parentPath: "/home/user",
    entries: [],
  }));

  let callCount = 0;
  let observedFinalStepToolChoice: unknown;
  const mockModel = new MockLanguageModelV4({
    doGenerate: async (callOptions) => {
      callCount++;
      const onlySubmit =
        Array.isArray(callOptions.tools) &&
        callOptions.tools.length === 1 &&
        callOptions.tools[0].name === "submit_decision";

      if (onlySubmit) {
        observedFinalStepToolChoice = callOptions.toolChoice;
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-final-submit",
              toolName: "submit_decision",
              input: JSON.stringify({
                action: "direct_reply",
                messageToUser: "The project directory is empty.",
              }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage: mockUsage,
          warnings: [],
        };
      }

      return {
        content: [
          {
            type: "tool-call",
            toolCallId: `call-list-${callCount}`,
            toolName: "list_files",
            input: JSON.stringify({
              runnerId: "runner-1",
              path: "/home/user/app",
            }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: mockUsage,
        warnings: [],
      };
    },
  });

  const decision = await decideGenAction(
    "What is in app?",
    mockCtx,
    emptyMemory,
    [],
    { model: mockModel },
  );

  assert.equal(mockModel.doGenerateCalls.length, 8);
  assert.deepEqual(observedFinalStepToolChoice, { type: "tool", toolName: "submit_decision" });
  assert.equal(decision.action, "direct_reply");
  assert.equal(decision.messageToUser, "The project directory is empty.");
});

test("decideGenAction rejects a verified-sounding reply with no tool call and retries", async (t) => {
  t.mock.method(runnerManager, "sendRequest", async (_runnerId: string, method: string) => {
    if (method === "git.tag") {
      return { ok: true, isGitRepo: true, tags: ["v0.4.0"], total: 1, truncated: false };
    }
    throw new Error(`unexpected method: ${method}`);
  });

  let step = 0;
  const mockModel = new MockLanguageModelV4({
    doGenerate: async () => {
      step++;
      if (step === 1) {
        // Unsupported claim: no tool was called, yet it says it checked.
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-bad-submit",
              toolName: "submit_decision",
              input: JSON.stringify({
                action: "direct_reply",
                messageToUser: "I checked git tag and the repository has no tags.",
              }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage: mockUsage,
          warnings: [],
        };
      }

      if (step === 2) {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-git-tag",
              toolName: "git_tag",
              input: JSON.stringify({ runnerId: "runner-1", repoPath: "/home/user/app" }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage: mockUsage,
          warnings: [],
        };
      }

      return {
        content: [
          {
            type: "tool-call",
            toolCallId: "call-good-submit",
            toolName: "submit_decision",
            input: JSON.stringify({
              action: "direct_reply",
              messageToUser: "There is 1 tag: v0.4.0.",
              evidence: ['git_tag({"repoPath":"/home/user/app"}) => ["v0.4.0"]'],
            }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: mockUsage,
        warnings: [],
      };
    },
  });

  const decision = await decideGenAction(
    "Does app have tags?",
    mockCtx,
    emptyMemory,
    [],
    { model: mockModel },
  );

  assert.equal(step, 3);
  assert.equal(decision.action, "direct_reply");
  assert.equal(decision.messageToUser, "There is 1 tag: v0.4.0.");
  assert.deepEqual(decision.evidence, ['git_tag({"repoPath":"/home/user/app"}) => ["v0.4.0"]']);
});

test("decideGenAction does not replay absence facts from memory", async () => {
  let serializedPrompt = "";
  const mockModel = new MockLanguageModelV4({
    doGenerate: async (callOptions) => {
      serializedPrompt = JSON.stringify(callOptions.prompt);
      return {
        content: [
          {
            type: "tool-call",
            toolCallId: "call-greeting",
            toolName: "submit_decision",
            input: JSON.stringify({ action: "direct_reply", messageToUser: "Hi!" }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: mockUsage,
        warnings: [],
      };
    },
  });

  await decideGenAction("hi", mockCtx, {
    ...emptyMemory,
    facts: ["nami project repo git tag is empty", "nami project path is /repos/nami"],
  }, [], { model: mockModel });

  assert.doesNotMatch(serializedPrompt, /git tag is empty/);
  assert.match(serializedPrompt, /nami project path is \/repos\/nami/);
  assert.match(serializedPrompt, /NOT verified in this run/);
});

test("decideGenAction adds an unverified caveat when the retry still claims unverified facts", async () => {
  let step = 0;
  const mockModel = new MockLanguageModelV4({
    doGenerate: async () => {
      step++;
      return {
        content: [
          {
            type: "tool-call",
            toolCallId: `call-bad-submit-${step}`,
            toolName: "submit_decision",
            input: JSON.stringify({
              action: "direct_reply",
              messageToUser: "我确认 git tag 的输出为空。",
            }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: mockUsage,
        warnings: [],
      };
    },
  });

  const decision = await decideGenAction(
    "nami 的 tag 是多少？",
    mockCtx,
    emptyMemory,
    [],
    { model: mockModel },
  );

  assert.equal(step, 2);
  assert.match(decision.messageToUser, /未能通过只读工具验证/);
  assert.match(decision.messageToUser, /我确认 git tag 的输出为空/);
});
