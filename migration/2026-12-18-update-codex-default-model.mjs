import fs from "fs/promises";
import path from "path";

const DEFAULT_MODEL = "gpt-6.2-sol";

export default async function migrate({ configDir }) {
  const configFile = path.join(configDir, "arondo.json");
  let config;
  try {
    config = JSON.parse(await fs.readFile(configFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  const codex = (config.setitngs?.agentModels || config.agentModels)?.codex;
  if (!codex || (codex.defaultModel !== undefined && codex.defaultModel !== "gpt-6-sol")) return;

  codex.defaultModel = DEFAULT_MODEL;
  if (Array.isArray(codex.availableModels)
    && !codex.availableModels.some((line) => line.split("#")[0].trim() === DEFAULT_MODEL)) {
    codex.availableModels.unshift(`${DEFAULT_MODEL} # Fast, go-to model for coding and everyday work.`);
  }

  const tempFile = `${configFile}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(config, null, 2), "utf8");
  await fs.rename(tempFile, configFile);
  console.log("[migration] updated Codex default model to gpt-6.2-sol");
}
