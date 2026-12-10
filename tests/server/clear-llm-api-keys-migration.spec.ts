import { test, expect } from "@playwright/test";
import fs from "fs/promises";
import os from "os";
import path from "path";
import migrateClearLlmApiKeys from "../../migration/2026-12-10-clear-llm-api-keys.mjs";

test("clears legacy plaintext llmApiKeys once and preserves later custom env var names", async () => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "arondo-clear-llm-keys-"));
  const configFile = path.join(configDir, "arondo.json");

  try {
    await fs.writeFile(
      configFile,
      JSON.stringify(
        {
          clients: [{ tokenHash: "sha256:abc", uuid: "u1", name: "Admin", type: "admin" }],
          runners: [],
          setitngs: {
            sessionArchiveDays: 3,
            llmApiKeys: {
              GOOGLE_GENERATIVE_AI_API_KEY: "AIzaSy-legacy-plaintext",
              TYPESAFE_API_KEY: "apikey_legacy_plaintext",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    await migrateClearLlmApiKeys({ configDir });

    const migrated = JSON.parse(await fs.readFile(configFile, "utf8"));
    expect(migrated.setitngs.llmApiKeys).toEqual({
      ENV_TYPESAFE_API_KEY: "TYPESAFE_API_KEY",
      ENV_ANTHROPIC_API_KEY: "ANTHROPIC_API_KEY",
      ENV_OPENAI_API_KEY: "OPENAI_API_KEY",
      ENV_GOOGLE_GENERATIVE_AI_API_KEY: "GOOGLE_GENERATIVE_AI_API_KEY",
      ENV_GOOGLE_TTS_API_KEY: "GOOGLE_TTS_API_KEY",
    });
    expect(migrated.setitngs.sessionArchiveDays).toBe(3);
    expect(migrated.clients).toHaveLength(1);

    // User later configures custom env var names under setitngs.llmApiKeys
    migrated.setitngs.llmApiKeys.ENV_ANTHROPIC_API_KEY = "MY_CUSTOM_ANTHROPIC_KEY";
    await fs.writeFile(configFile, JSON.stringify(migrated, null, 2), "utf8");

    // Subsequent startups must not wipe out the custom env var names
    await migrateClearLlmApiKeys({ configDir });
    const afterRestart = JSON.parse(await fs.readFile(configFile, "utf8"));
    expect(afterRestart.setitngs.llmApiKeys).toEqual({
      ENV_TYPESAFE_API_KEY: "TYPESAFE_API_KEY",
      ENV_ANTHROPIC_API_KEY: "MY_CUSTOM_ANTHROPIC_KEY",
      ENV_OPENAI_API_KEY: "OPENAI_API_KEY",
      ENV_GOOGLE_GENERATIVE_AI_API_KEY: "GOOGLE_GENERATIVE_AI_API_KEY",
      ENV_GOOGLE_TTS_API_KEY: "GOOGLE_TTS_API_KEY",
    });
  } finally {
    await fs.rm(configDir, { recursive: true, force: true });
  }
});
