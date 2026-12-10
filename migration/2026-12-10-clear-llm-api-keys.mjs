import fs from "fs/promises";
import path from "path";

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeJsonAtomic(filePath, value) {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  await fs.rename(tempPath, filePath);
}

const DEFAULT_LLM_API_KEY_ENV_VARS = {
  ENV_TYPESAFE_API_KEY: "TYPESAFE_API_KEY",
  ENV_ANTHROPIC_API_KEY: "ANTHROPIC_API_KEY",
  ENV_OPENAI_API_KEY: "OPENAI_API_KEY",
  ENV_GOOGLE_GENERATIVE_AI_API_KEY: "GOOGLE_GENERATIVE_AI_API_KEY",
  ENV_GOOGLE_TTS_API_KEY: "GOOGLE_TTS_API_KEY",
};

export default async function migrate({ configDir }) {
  const configFile = path.join(configDir, "arondo.json");
  const config = await readJsonIfExists(configFile);
  if (!config || typeof config !== "object") return;

  if (!config.setitngs || typeof config.setitngs !== "object") {
    config.setitngs = {};
  }

  const current = config.setitngs.llmApiKeys;
  const currentObj = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const next = {};
  let changed = !current || typeof current !== "object" || Array.isArray(current);

  for (const [envKey, defaultEnvVar] of Object.entries(DEFAULT_LLM_API_KEY_ENV_VARS)) {
    const existing = typeof currentObj[envKey] === "string" ? currentObj[envKey].trim() : "";
    if (existing) {
      next[envKey] = existing;
    } else {
      next[envKey] = defaultEnvVar;
      changed = true;
    }
  }

  // Any legacy non-ENV_* key (including old plaintext API keys) is dropped.
  for (const key of Object.keys(currentObj)) {
    if (!(key in DEFAULT_LLM_API_KEY_ENV_VARS)) {
      changed = true;
    }
  }

  if (!changed) return;

  config.setitngs.llmApiKeys = next;
  await writeJsonAtomic(configFile, config);
  console.log("[migration] migrated llmApiKeys to ENV_* default env var names in arondo.json");
}
