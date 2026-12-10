import { test, expect } from "@playwright/test";
import crypto from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import migrateHashTokens from "../../migration/2026-12-10-hash-arondo-tokens.mjs";

function expectedHash(token: string): string {
  return `sha256:${crypto.createHash("sha256").update(token, "utf8").digest("hex")}`;
}

test("converts plaintext client and runner tokens to tokenHash and preserves cli.clientToken", async () => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "arondo-hash-tokens-"));
  const configFile = path.join(configDir, "arondo.json");

  try {
    const initial = {
      clients: [
        {
          token: "admin-secret-token",
          uuid: "admin-uuid-1",
          name: "Admin",
          type: "admin",
        },
        {
          tokenHash: expectedHash("already-hashed-user"),
          tokenPrefix: "alr",
          uuid: "user-uuid-2",
          name: "Migrated User",
          type: "user",
        },
      ],
      runners: [
        {
          id: "runner-token-id-1",
          token: "runner-secret-token",
          name: "dev-box",
          createdAt: 1700000000000,
          boundRunnerId: null,
        },
      ],
      cli: {
        server: "http://localhost:3250",
        clientToken: "admin-secret-token",
      },
      setitngs: {
        sessionArchiveDays: 3,
      },
    };

    await fs.writeFile(configFile, JSON.stringify(initial, null, 2), "utf8");

    await migrateHashTokens({ configDir });
    const migrated = JSON.parse(await fs.readFile(configFile, "utf8"));

    expect(migrated.clients[0]).toEqual({
      tokenHash: expectedHash("admin-secret-token"),
      tokenPrefix: "adm",
      uuid: "admin-uuid-1",
      name: "Admin",
      type: "admin",
    });
    expect(migrated.clients[0].token).toBeUndefined();

    expect(migrated.clients[1]).toEqual({
      tokenHash: expectedHash("already-hashed-user"),
      tokenPrefix: "alr",
      uuid: "user-uuid-2",
      name: "Migrated User",
      type: "user",
    });

    expect(migrated.runners[0]).toEqual({
      id: "runner-token-id-1",
      tokenHash: expectedHash("runner-secret-token"),
      tokenPrefix: "run",
      name: "dev-box",
      createdAt: 1700000000000,
      boundRunnerId: null,
    });
    expect(migrated.runners[0].token).toBeUndefined();

    expect(migrated.cli).toEqual({
      server: "http://localhost:3250",
      clientToken: "admin-secret-token",
    });
    expect(migrated.setitngs).toEqual({ sessionArchiveDays: 3 });

    // Running the migration a second time must be a no-op
    const statBefore = await fs.stat(configFile);
    await migrateHashTokens({ configDir });
    const secondPass = JSON.parse(await fs.readFile(configFile, "utf8"));
    expect(secondPass).toEqual(migrated);
    const statAfter = await fs.stat(configFile);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);
  } finally {
    await fs.rm(configDir, { recursive: true, force: true });
  }
});
