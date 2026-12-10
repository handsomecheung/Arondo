import crypto from "node:crypto";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";

const hashToken = (token: string) =>
  `sha256:${crypto.createHash("sha256").update(token, "utf8").digest("hex")}`;

const testDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "arondo-test-auth-"));
process.env.ARONDO_CONFIG_DIR = testDir;
fsSync.writeFileSync(
  path.join(testDir, "arondo.json"),
  JSON.stringify({
    clients: [
      { tokenHash: hashToken("admin-token"), tokenPrefix: "adm", type: "admin" },
      { tokenHash: hashToken("user-token"), tokenPrefix: "use", type: "user" },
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

async function getUninstallRoute() {
  const mod = await import("../../app/api/skills/uninstall/route");
  return mod.POST;
}

async function getInstallRoute() {
  const mod = await import("../../app/api/skills/install/route");
  return mod.POST;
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

test("POST /api/skills/uninstall requires admin role and validates input", async () => {
  const POST = await getUninstallRoute();
  const forbiddenReq = new NextRequest("http://localhost/api/skills/uninstall", {
    method: "POST",
    headers: { "x-arondo-token": "user-token", "content-type": "application/json" },
    body: JSON.stringify({ skills: ["test-skill"] }),
  });
  const forbiddenRes = await POST(forbiddenReq);
  assert.equal(forbiddenRes.status, 403);

  for (const payload of [
    {},
    { skills: [] },
    { skills: ["../bad"] },
    { skills: ["--all"] },
  ]) {
    const req = new NextRequest("http://localhost/api/skills/uninstall", {
      method: "POST",
      headers: { "x-arondo-token": "admin-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const res = await POST(req);
    assert.equal(res.status, 400);
  }
});

test("POST /api/skills/uninstall dispatches across all connected runners and updates cache", async (t) => {
  const GETInstalled = await getRoute();
  const GETCache = await getCacheRoute();
  const POSTUninstall = await getUninstallRoute();

  // Populate cache for two runners: r1 and r2
  t.mock.method(runnerManager, "getRunner", (id: string) => ({
    info: { id, name: id === "r1" ? "Runner 1" : "Runner 2", connected: true },
  }));
  t.mock.method(runnerManager, "sendRequest", async (runnerId: string, method: string) => {
    assert.equal(method, "skills.list");
    if (runnerId === "r1") {
      return {
        skills: [
          { name: "skill-a", path: "/a", agents: ["Codex"], source: "owner/repo" },
          { name: "skill-b", path: "/b", agents: ["Claude Code"], source: "owner/repo" },
        ],
        raw: "",
      };
    }
    return {
      skills: [
        { name: "skill-a", path: "/a2", agents: ["Codex"], source: "owner/repo" },
        { name: "skill-c", path: "/c", agents: ["Pi"], source: "owner/repo" },
      ],
      raw: "",
    };
  });
  await GETInstalled(
    new NextRequest("http://localhost/api/skills/installed?runnerId=r1", {
      headers: { "x-arondo-token": "admin-token" },
    }),
  );
  await GETInstalled(
    new NextRequest("http://localhost/api/skills/installed?runnerId=r2", {
      headers: { "x-arondo-token": "admin-token" },
    }),
  );

  // Now mock r1 (connected), r2 (disconnected), and r3 (old runner without capability)
  t.mock.method(runnerManager, "getAllKnownRunners", async () => [
    { id: "r1", name: "Runner 1", connected: true, capabilities: ["skills.list", "skills.uninstall"] },
    { id: "r2", name: "Runner 2", connected: false, capabilities: ["skills.list", "skills.uninstall"] },
    { id: "r3", name: "Runner 3", connected: true, capabilities: ["skills.list"] },
  ]);
  const calls: Array<{ runnerId: string; method: string; payload: unknown }> = [];
  t.mock.method(runnerManager, "sendRequest", async (runnerId: string, method: string, payload: unknown) => {
    calls.push({ runnerId, method, payload });
    return { skills: (payload as { skills: string[] }).skills, output: "Removed" };
  });

  const res = await POSTUninstall(
    new NextRequest("http://localhost/api/skills/uninstall", {
      method: "POST",
      headers: { "x-arondo-token": "admin-token", "content-type": "application/json" },
      body: JSON.stringify({ skills: ["skill-a", "skill-b", "skill-a"] }),
    }),
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.skills, ["skill-a", "skill-b"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].runnerId, "r1");
  assert.equal(calls[0].method, "skills.uninstall");
  assert.deepEqual(calls[0].payload, { skills: ["skill-a", "skill-b"] });
  assert.equal(data.results.length, 2);
  assert.equal(data.results[0].runnerId, "r1");
  assert.equal(data.results[0].status, "success");
  assert.equal(data.results[1].runnerId, "r3");
  assert.equal(data.results[1].status, "failed");
  assert.match(data.results[1].error, /Update and restart runner/);

  // Verify cache removed skill-a & skill-b from r1, but kept r2 intact since r2 was disconnected
  const cacheRes = await GETCache(
    new NextRequest("http://localhost/api/skills/installed/cache", {
      headers: { "x-arondo-token": "admin-token" },
    }),
  );
  const cacheData = await cacheRes.json();
  const r1Entry = cacheData.runners.find((r: { runnerId: string }) => r.runnerId === "r1");
  const r2Entry = cacheData.runners.find((r: { runnerId: string }) => r.runnerId === "r2");
  assert.deepEqual(r1Entry.skills, []);
  assert.equal(r2Entry.skills.length, 2);
});

test("POST /api/skills/install targets all agents across all connected runners and ignores offline runners", async (t) => {
  const POSTInstall = await getInstallRoute();

  t.mock.method(runnerManager, "getAllKnownRunners", async () => [
    { id: "r1", name: "Runner 1", connected: true, capabilities: ["skills.install"] },
    { id: "r2", name: "Runner 2", connected: false, capabilities: ["skills.install"] },
    { id: "r3", name: "Runner 3", connected: true, capabilities: [] },
  ]);
  t.mock.method(runnerManager, "getRunner", (id: string) => ({
    info: { id, name: id === "r1" ? "Runner 1" : "Runner 3", connected: true },
  }));
  t.mock.method(runnerManager, "sendRequest", async () => ({
    results: [
      { agent: "codex", status: "success", output: "ok" },
      { agent: "claude-code", status: "success", output: "ok" },
      { agent: "antigravity-cli", status: "success", output: "ok" },
    ],
  }));

  const res = await POSTInstall(
    new NextRequest("http://localhost/api/skills/install", {
      method: "POST",
      headers: { "x-arondo-token": "admin-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: "owner/repo",
        skill: "my-skill",
        replace: false,
      }),
    }),
  );
  assert.equal(res.status, 202);
  const job = await res.json();
  assert.deepEqual(job.targets, [
    { runnerId: "r1", agents: ["codex", "claude-code", "antigravity-cli"] },
  ]);
  assert.equal(job.results.length, 3);
});

test("POST /api/skills/uninstall only targets selected runnerIds", async (t) => {
  const POSTUninstall = await getUninstallRoute();
  t.mock.method(runnerManager, "getAllKnownRunners", async () => [
    { id: "r1", name: "Runner 1", connected: true, capabilities: ["skills.uninstall"] },
    { id: "r2", name: "Runner 2", connected: true, capabilities: ["skills.uninstall"] },
  ]);
  const calls: string[] = [];
  t.mock.method(runnerManager, "sendRequest", async (runnerId: string) => {
    calls.push(runnerId);
    return { output: "Removed" };
  });
  const post = (body: unknown) =>
    POSTUninstall(
      new NextRequest("http://localhost/api/skills/uninstall", {
        method: "POST",
        headers: { "x-arondo-token": "admin-token", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  const res = await post({ skills: ["skill-a"], runnerIds: ["r2"] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(calls, ["r2"]);
  assert.deepEqual(
    data.results.map((r: { runnerId: string }) => r.runnerId),
    ["r2"],
  );

  const empty = await post({ skills: ["skill-a"], runnerIds: [] });
  assert.equal(empty.status, 400);
});

test("POST /api/skills/install only targets selected runnerIds", async (t) => {
  const POSTInstall = await getInstallRoute();
  t.mock.method(runnerManager, "getAllKnownRunners", async () => [
    { id: "r1", name: "Runner 1", connected: true, capabilities: ["skills.install"] },
    { id: "r2", name: "Runner 2", connected: true, capabilities: ["skills.install"] },
  ]);
  t.mock.method(runnerManager, "getRunner", (id: string) => ({
    info: { id, name: id, connected: true },
  }));
  t.mock.method(runnerManager, "sendRequest", async () => ({
    results: [{ agent: "codex", status: "success", output: "ok" }],
  }));

  const res = await POSTInstall(
    new NextRequest("http://localhost/api/skills/install", {
      method: "POST",
      headers: { "x-arondo-token": "admin-token", "content-type": "application/json" },
      body: JSON.stringify({
        source: "owner/repo",
        skill: "my-skill",
        replace: false,
        runnerIds: ["r2"],
      }),
    }),
  );
  assert.equal(res.status, 202);
  const job = await res.json();
  assert.deepEqual(
    job.targets.map((target: { runnerId: string }) => target.runnerId),
    ["r2"],
  );
  assert.equal("runnerIds" in job, false);
});
