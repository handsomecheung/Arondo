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

async function getRoute() {
  const mod = await import("../../app/api/skills/installed/route");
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
