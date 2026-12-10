import fs from "fs";
import path from "path";
import { getConfigDir, getInnerAutomodelMethod } from "../config";

export type LlmProvider = "typesafe" | "anthropic" | "openai" | "google";
export type LlmApiKeyName =
  | "TYPESAFE_API_KEY"
  | "ANTHROPIC_API_KEY"
  | "OPENAI_API_KEY"
  | "GOOGLE_GENERATIVE_AI_API_KEY"
  | "GOOGLE_TTS_API_KEY";

export type LlmApiKeySettingKey = `ENV_${LlmApiKeyName}`;

export const LLM_API_KEY_DEFAULTS: Record<LlmApiKeySettingKey, LlmApiKeyName> = {
  ENV_TYPESAFE_API_KEY: "TYPESAFE_API_KEY",
  ENV_ANTHROPIC_API_KEY: "ANTHROPIC_API_KEY",
  ENV_OPENAI_API_KEY: "OPENAI_API_KEY",
  ENV_GOOGLE_GENERATIVE_AI_API_KEY: "GOOGLE_GENERATIVE_AI_API_KEY",
  ENV_GOOGLE_TTS_API_KEY: "GOOGLE_TTS_API_KEY",
};

export const LLM_API_KEY_SETTING_KEYS = Object.keys(LLM_API_KEY_DEFAULTS) as LlmApiKeySettingKey[];

const CONFIG_FILE = path.join(getConfigDir(), "arondo.json");

export const PROVIDER_PRIORITY: { provider: Exclude<LlmProvider, "typesafe">; keyName: LlmApiKeySettingKey }[] = [
  { provider: "anthropic", keyName: "ENV_ANTHROPIC_API_KEY" },
  { provider: "openai", keyName: "ENV_OPENAI_API_KEY" },
  { provider: "google", keyName: "ENV_GOOGLE_GENERATIVE_AI_API_KEY" },
];

export const PROVIDER_MODELS: Record<Exclude<LlmProvider, "typesafe">, string> = {
  anthropic: "claude-haiku-4-5",
  openai: "gpt-5.4-mini",
  google: "gemini-3.5-flash-lite",
};

export interface LlmConfig {
  provider: Exclude<LlmProvider, "typesafe">;
  model: string;
  timeoutMs: number;
  apiKey: string;
}

export interface JevConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export interface LlmApiKeyStatus {
  configured: boolean;
  envVarName: string;
  customEnvVarName?: string;
  source: "env" | "none";
}

interface LlmSettingsFile {
  setitngs?: {
    enableAutomodel?: boolean;
    llmApiKeys?: Partial<Record<LlmApiKeySettingKey, string>>;
  };
}

export function isAutomodelEnabled(): boolean {
  if (process.env.ARONDO_ENABLE_AUTOMODEL === "true") return true;
  if (process.env.ARONDO_ENABLE_AUTOMODEL === "false") return false;
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw) as LlmSettingsFile;
    return parsed.setitngs?.enableAutomodel === true;
  } catch {
    return false;
  }
}

function resolveDefaultEnvVar(settingKey: LlmApiKeySettingKey): { envVarName: string; value: string | undefined } {
  const defaultName = LLM_API_KEY_DEFAULTS[settingKey];
  if (defaultName === "TYPESAFE_API_KEY") {
    const primary = process.env.TYPESAFE_API_KEY?.trim();
    if (primary) return { envVarName: "TYPESAFE_API_KEY", value: primary };
    const legacy = process.env.JEV_API_KEY?.trim();
    if (legacy) return { envVarName: "JEV_API_KEY", value: legacy };
    return { envVarName: "TYPESAFE_API_KEY", value: undefined };
  }
  return { envVarName: defaultName, value: process.env[defaultName]?.trim() || undefined };
}

export function getLlmApiKeyStatus(
  stored: Partial<Record<LlmApiKeySettingKey, string>> = readStoredApiKeys(),
): Record<LlmApiKeySettingKey, LlmApiKeyStatus> {
  const result = {} as Record<LlmApiKeySettingKey, LlmApiKeyStatus>;
  for (const key of LLM_API_KEY_SETTING_KEYS) {
    const rawStored = stored[key]?.trim() || undefined;
    const defaultName = LLM_API_KEY_DEFAULTS[key];
    const customEnvVarName = rawStored && rawStored !== defaultName ? rawStored : undefined;
    const resolved = customEnvVarName
      ? { envVarName: customEnvVarName, value: process.env[customEnvVarName]?.trim() || undefined }
      : resolveDefaultEnvVar(key);
    const configured = !!resolved.value;
    result[key] = {
      configured,
      envVarName: resolved.envVarName,
      ...(customEnvVarName ? { customEnvVarName } : {}),
      source: configured ? "env" : "none",
    };
  }
  return result;
}

function readStoredApiKeys(): Partial<Record<LlmApiKeySettingKey, string>> {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw) as LlmSettingsFile;
    return parsed.setitngs?.llmApiKeys ?? {};
  } catch {
    return {};
  }
}

function readApiKey(settingKey: LlmApiKeySettingKey, stored: Partial<Record<LlmApiKeySettingKey, string>>): string | undefined {
  const rawStored = stored[settingKey]?.trim();
  if (rawStored && rawStored !== LLM_API_KEY_DEFAULTS[settingKey]) {
    return process.env[rawStored]?.trim() || undefined;
  }
  return resolveDefaultEnvVar(settingKey).value;
}

export function getGoogleTtsApiKey(): string | undefined {
  return readApiKey("ENV_GOOGLE_TTS_API_KEY", readStoredApiKeys());
}

export function getJevConfig(timeoutMs = 3000): JevConfig | null {
  const stored = readStoredApiKeys();
  const apiKey = readApiKey("ENV_TYPESAFE_API_KEY", stored);
  if (apiKey) {
    return {
      apiKey,
      model: process.env.TYPESAFE_MODEL?.trim() || "jev-latest",
      timeoutMs,
    };
  }
  return null;
}

export function getAnyLlmConfig(timeoutMs = 15_000): LlmConfig | null {
  const stored = readStoredApiKeys();
  for (const { provider, keyName } of PROVIDER_PRIORITY) {
    const apiKey = readApiKey(keyName, stored);
    if (apiKey) {
      return {
        provider,
        model: PROVIDER_MODELS[provider],
        apiKey,
        timeoutMs,
      };
    }
  }

  return null;
}

export function getAutomodelConfig(): (LlmConfig | { provider: "typesafe"; model: string; apiKey: string; timeoutMs: number }) | null {
  if (!isAutomodelEnabled()) {
    return null;
  }
  const method = getInnerAutomodelMethod();
  if (method === "DM") {
    const jev = getJevConfig();
    if (jev) {
      return {
        provider: "typesafe",
        model: jev.model,
        apiKey: jev.apiKey,
        timeoutMs: jev.timeoutMs,
      };
    }
  }
  return getAnyLlmConfig(2000);
}
