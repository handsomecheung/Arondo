import fs from "fs/promises";
import path from "path";

const RETIRED_ANTIGRAVITY_MODEL = /^(?:Gemini 4 Argon(?:\s+\((?:Low|Medium|High|XHigh|Max)\))?|Orchestrator \(Argon\))$/i;
const RETIRED_OPENCODE_FAMILY = "opencode-go/gemini-4-argon";

function parseModelName(line) {
  if (!line || typeof line !== "string") return "";
  const idx = line.indexOf("#");
  return (idx >= 0 ? line.slice(0, idx) : line).trim();
}

// OpenCode variants are part of the model name, while comments are whitespace-delimited.
function parseOpencodeModel(line) {
  if (!line || typeof line !== "string") return "";
  return line.replace(/(^|\s)#.*$/, "").trim();
}

function isRetiredAntigravityModel(line) {
  return RETIRED_ANTIGRAVITY_MODEL.test(parseModelName(line));
}

function isRetiredOpencodeModel(line) {
  return parseOpencodeModel(line).split("#")[0] === RETIRED_OPENCODE_FAMILY;
}

function filterRetired(list, isRetired) {
  if (!Array.isArray(list)) return null;
  const next = list.filter((line) => !isRetired(line));
  return next.length === list.length ? null : next;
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

  const agentModels = config.setitngs?.agentModels || config.agentModels;
  if (!agentModels || typeof agentModels !== "object") return;

  let changed = false;

  const agy = agentModels.antigravity;
  if (agy && typeof agy === "object") {
    const flatModels = filterRetired(agy.availableModels, isRetiredAntigravityModel);
    if (flatModels) {
      agy.availableModels = flatModels;
      changed = true;
    }
    if (typeof agy.defaultModel === "string" && isRetiredAntigravityModel(agy.defaultModel)) {
      delete agy.defaultModel;
      changed = true;
    }

    for (const groupName of ["gemini", "other"]) {
      const group = agy[groupName];
      if (!group || typeof group !== "object") continue;
      const models = filterRetired(group.availableModels, isRetiredAntigravityModel);
      if (models) {
        group.availableModels = models;
        changed = true;
      }
      if (typeof group.defaultModel === "string" && isRetiredAntigravityModel(group.defaultModel)) {
        delete group.defaultModel;
        changed = true;
      }
    }

    if (agy.argon) {
      delete agy.argon;
      changed = true;
    }
  }

  const opencode = agentModels.opencode;
  if (opencode && typeof opencode === "object") {
    for (const key of ["availableModels", "freeModels"]) {
      const models = filterRetired(opencode[key], isRetiredOpencodeModel);
      if (models) {
        opencode[key] = models;
        changed = true;
      }
    }
    if (typeof opencode.defaultModel === "string" && isRetiredOpencodeModel(opencode.defaultModel)) {
      delete opencode.defaultModel;
      changed = true;
    }
  }

  if (!changed) return;

  await writeJsonAtomic(configFile, config);
  console.log("[migration] removed retired Gemini 4 Argon models");
}
