import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";

const testDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "arondo-test-auth-"));
process.env.ARONDO_CONFIG_DIR = testDir;
fsSync.writeFileSync(
  path.join(testDir, "arondo.json"),
  JSON.stringify({
    clients: [
      { token: "admin-token", type: "admin" },
      { token: "user-token", type: "user" },
    ],
    runners: [],
  }),
);

import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { runnerManager } from "../../lib/runner-manager";
import {
  getMissingSupportedAgents,
  groupMergedSkillsByRepo,
  LOCAL_SKILL_REPO_LABEL,
  mergeInstalledSkillsByRunner,
} from "../../lib/skills";

async function getRoute() {
  const mod = await import("../../app/api/skills/installed/route");
  return mod.GET;
}

async function getCacheRoute() {
  const mod = await import("../../app/api/skills/installed/cache/route");
  return mod.GET;
}

test("GET /api/skills/installed requires admin role", async () => {
  const GET = await getRoute();
  const req = new NextRequest("http://localhost/api/skills/installed?runnerId=r1", {
    headers: { "x-arondo-token": "user-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 403);
  const data = await res.json();
  assert.equal(data.error, "Admin role required");
});

test("GET /api/skills/installed requires runnerId parameter", async () => {
  const GET = await getRoute();
  const req = new NextRequest("http://localhost/api/skills/installed", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.error, "runnerId parameter is required");
});

test("GET /api/skills/installed returns 404 for unknown runner", async (t) => {
  const GET = await getRoute();
  t.mock.method(runnerManager, "getRunner", () => undefined);
  const req = new NextRequest("http://localhost/api/skills/installed?runnerId=unknown", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 404);
  const data = await res.json();
  assert.match(data.error, /not found/);
});

test("GET /api/skills/installed returns 400 for disconnected runner", async (t) => {
  const GET = await getRoute();
  t.mock.method(runnerManager, "getRunner", () => ({
    info: { id: "r1", name: "Runner 1", connected: false },
  }));
  const req = new NextRequest("http://localhost/api/skills/installed?runnerId=r1", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.match(data.error, /disconnected/);
});

test("GET /api/skills/installed returns skills from connected runner", async (t) => {
  const GET = await getRoute();
  t.mock.method(runnerManager, "getRunner", () => ({
    info: { id: "r1", name: "Runner 1", connected: true },
  }));
  t.mock.method(runnerManager, "sendRequest", async (_runnerId: string, method: string) => {
    assert.equal(method, "skills.list");
    return {
      skills: [
        {
          name: "test-skill",
          path: "/home/box/.agents/skills/test-skill",
          scope: "global",
          agents: ["Codex"],
          source: "owner/repo",
        },
      ],
      raw: "test-skill output",
    };
  });

  const req = new NextRequest("http://localhost/api/skills/installed?runnerId=r1", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.runnerId, "r1");
  assert.equal(data.runnerName, "Runner 1");
  assert.equal(data.skills.length, 1);
  assert.equal(data.skills[0].name, "test-skill");
  assert.equal(data.raw, "test-skill output");
});

test("GET /api/skills/installed returns 500 when runner request fails", async (t) => {
  const GET = await getRoute();
  t.mock.method(runnerManager, "getRunner", () => ({
    info: { id: "r1", name: "Runner 1", connected: true },
  }));
  t.mock.method(runnerManager, "sendRequest", async () => {
    throw new Error("CLI failed");
  });

  const req = new NextRequest("http://localhost/api/skills/installed?runnerId=r1", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 500);
  const data = await res.json();
  assert.match(data.error, /Failed to list installed skills/);
});

test("GET /api/skills/installed returns 409 when runner lacks skills.list capability", async (t) => {
  const GET = await getRoute();
  t.mock.method(runnerManager, "getRunner", () => ({
    info: {
      id: "r1",
      name: "Old Runner",
      connected: true,
      capabilities: ["skills.install"],
    },
  }));
  const req = new NextRequest("http://localhost/api/skills/installed?runnerId=r1", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GET(req);
  assert.equal(res.status, 409);
  const data = await res.json();
  assert.match(data.error, /Update and restart runner/);
});

test("mergeInstalledSkillsByRunner merges skills across runners and sorts alphabetically", () => {
  const merged = mergeInstalledSkillsByRunner([
    {
      runnerId: "r1",
      runnerName: "Runner One",
      hostname: "host-1",
      skills: [
        {
          name: "zeta-skill",
          path: "/home/a/.agents/skills/zeta-skill",
          agents: ["Codex", "Claude Code"],
          source: "owner/zeta",
        },
        {
          name: "alpha-skill",
          path: "/home/a/.agents/skills/alpha-skill",
          description: "Alpha skill purpose",
          agents: ["Codex"],
          source: "owner/alpha",
        },
      ],
    },
    {
      runnerId: "r2",
      runnerName: "Runner Two",
      hostname: "host-2",
      skills: [
        {
          name: "alpha-skill",
          path: "/home/b/.agents/skills/alpha-skill",
          agents: ["OpenCode", "Codex"],
          source: "owner/alpha",
        },
      ],
    },
  ]);

  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, "alpha-skill");
  assert.equal(merged[0].description, "Alpha skill purpose");
  assert.deepEqual(merged[0].sources, ["owner/alpha"]);
  assert.deepEqual(merged[0].allAgents, ["Codex", "OpenCode"]);
  assert.equal(merged[0].occurrences.length, 2);
  assert.equal(merged[0].occurrences[0].runnerName, "Runner One");
  assert.equal(merged[0].occurrences[1].runnerName, "Runner Two");

  assert.equal(merged[1].name, "zeta-skill");
  assert.equal(merged[1].occurrences.length, 1);
  assert.equal(merged[1].occurrences[0].runnerName, "Runner One");

  const grouped = groupMergedSkillsByRepo([
    ...merged,
    {
      name: "local-skill",
      sources: [],
      sourceUrls: [],
      allAgents: ["Codex"],
      occurrences: [
        {
          runnerId: "r1",
          runnerName: "Runner One",
          path: "/home/a/.agents/skills/local-skill",
          agents: ["Codex"],
        },
      ],
    },
  ]);

  assert.deepEqual(
    grouped.map((g) => g.repo),
    ["owner/alpha", "owner/zeta", LOCAL_SKILL_REPO_LABEL],
  );
  assert.equal(grouped[0].skills[0].name, "alpha-skill");
});

test("GET /api/skills/installed/cache requires admin role and reads cached runner results", async () => {
  const GETCache = await getCacheRoute();
  const forbiddenReq = new NextRequest("http://localhost/api/skills/installed/cache", {
    headers: { "x-arondo-token": "user-token" },
  });
  const forbiddenRes = await GETCache(forbiddenReq);
  assert.equal(forbiddenRes.status, 403);

  const req = new NextRequest("http://localhost/api/skills/installed/cache", {
    headers: { "x-arondo-token": "admin-token" },
  });
  const res = await GETCache(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.cached, true);
  assert.equal(data.runners.length, 1);
  assert.equal(data.runners[0].runnerId, "r1");
  assert.equal(data.runners[0].skills[0].name, "test-skill");
});

test("getMissingSupportedAgents detects missing agents among the 5 supported agents", () => {
  assert.deepEqual(
    getMissingSupportedAgents([
      "Antigravity",
      "Antigravity CLI",
      "Claude Code",
      "Codex",
      "Gemini CLI",
      "OpenCode",
      "Pi",
    ]),
    [],
  );
  assert.deepEqual(
    getMissingSupportedAgents(["Antigravity", "Claude Code", "Codex", "OpenCode", "Pi"]),
    ["Antigravity CLI"],
  );
  assert.deepEqual(getMissingSupportedAgents(["Codex"]), [
    "Antigravity CLI",
    "Claude Code",
    "OpenCode",
    "Pi",
  ]);
});
