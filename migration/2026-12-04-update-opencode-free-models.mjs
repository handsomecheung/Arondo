import fs from "fs/promises";
import path from "path";

const RETIRED_FREE_MODELS = new Set([
  "opencode-go/beam-free",
  "opencode-go/beam-contributor",
  "opencode-go/iceman-contributor-free",
  "opencode/beam-free",
  "opencode/crouton-alpha-free",
  "opencode/glm-5.3-flash-free",
  "opencode/pulse-alpha-free",
]);

function parseModelName(line) {
  if (!line || typeof line !== "string") return "";
  return line.replace(/(^|\s)#.*$/, "").trim();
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
  await fs.writeFile(tempPath, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(tempPath, filePath);
}

export default async function migrate({ configDir }) {
  const configFile = path.join(configDir, "arondo.json");
  const config = await readJsonIfExists(configFile);
  if (!config || typeof config !== "object") return;

  const freeModels = config.setitngs?.agentModels?.opencode?.freeModels;
  if (!Array.isArray(freeModels)) return;

  const next = freeModels.filter((line) => !RETIRED_FREE_MODELS.has(parseModelName(line)));
  if (next.length === freeModels.length) return;

  config.setitngs.agentModels.opencode.freeModels = next;
  await writeJsonAtomic(configFile, config);
  console.log("[migration] removed retired or restricted OpenCode free models");
}
