import crypto from "crypto";
import fs from "fs/promises";
import path from "path";

function hashToken(token) {
  const digest = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  return `sha256:${digest}`;
}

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

function migrateTokenEntries(entries) {
  if (!Array.isArray(entries)) return false;
  let changed = false;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.token === "string" && entry.token.length > 0) {
      if (typeof entry.tokenHash !== "string" || entry.tokenHash.length === 0) {
        entry.tokenHash = hashToken(entry.token);
      }
      if (typeof entry.tokenPrefix !== "string" || entry.tokenPrefix.length === 0) {
        entry.tokenPrefix = entry.token.slice(0, 3);
      }
      delete entry.token;
      changed = true;
    } else if ("token" in entry) {
      delete entry.token;
      changed = true;
    }
  }
  return changed;
}

export default async function migrate({ configDir }) {
  const configFile = path.join(configDir, "arondo.json");
  const config = await readJsonIfExists(configFile);
  if (!config || typeof config !== "object") return;

  const clientsChanged = migrateTokenEntries(config.clients);
  const runnersChanged = migrateTokenEntries(config.runners);
  if (!clientsChanged && !runnersChanged) return;

  await writeJsonAtomic(configFile, config);
  console.log("[migration] converted plaintext client and runner tokens to tokenHash");
}
