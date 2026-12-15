import { createGoogle } from "@ai-sdk/google";
import { generateText } from "ai";
import { parseModelList } from "./agentModels";
import {
  DEFAULT_COST_MODEL_LINES,
  formatCostModelEntries,
  parseCostModelLines,
  VALID_COST_AGENT_TYPES,
  type CostModelEntry,
} from "./costModels";
import type { ConcreteAgentType } from "./agents";
import { getLlmApiKeyStatus, PROVIDER_MODELS } from "./llm/config";
import { getAgentModelsConfig, getAppSettings, updateAppSettings } from "./store";

export const COST_MODELS_MANUAL_COOLDOWN_MS = 5 * 60 * 1000;
export const COST_MODELS_AUTO_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

let activeRefreshPromise: Promise<CostModelsRefreshResult> | null = null;

export interface CostModelsRefreshResult {
  refreshed: boolean;
  lines: string[];
  lastRefreshedAt?: string;
  error?: string;
  cooldownRemainingMs?: number;
}

function getGoogleApiKey(): string | null {
  const status = getLlmApiKeyStatus().ENV_GOOGLE_GENERATIVE_AI_API_KEY;
  if (!status?.configured) return null;
  const envName = status.customEnvVarName || status.envVarName;
  return process.env[envName]?.trim() || null;
}

export function isGoogleCostRefreshConfigured(): boolean {
  return Boolean(getGoogleApiKey());
}

function collectConfiguredModelsForPrompt(
  agentModels: Awaited<ReturnType<typeof getAgentModelsConfig>>,
): { agentType: ConcreteAgentType; lines: string[] }[] {
  return [
    {
      agentType: "opencode",
      lines: [
        ...(agentModels.opencode?.freeModels ?? []),
        ...(agentModels.opencode?.availableModels ?? []),
      ],
    },
    {
      agentType: "claude",
      lines: agentModels.claude?.availableModels ?? [],
    },
    {
      agentType: "codex",
      lines: agentModels.codex?.availableModels ?? [],
    },
    {
      agentType: "antigravity",
      lines: [
        ...(agentModels.antigravity?.gemini?.availableModels ?? []),
        ...(agentModels.antigravity?.other?.availableModels ?? []),
      ],
    },
    {
      agentType: "pi",
      lines: agentModels.pi?.availableModels ?? [],
    },
  ];
}

function extractJsonArray(text: string): unknown[] | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function generateCostModelsViaGemini(apiKey: string): Promise<string[]> {
  const agentModels = await getAgentModelsConfig();
  const configuredGroups = collectConfiguredModelsForPrompt(agentModels);
  const allowedByAgent = new Map<ConcreteAgentType, Set<string>>();
  for (const group of configuredGroups) {
    const parsed = parseModelList(group.lines);
    allowedByAgent.set(group.agentType, new Set(parsed));
  }

  const google = createGoogle({ apiKey });
  const modelId = PROVIDER_MODELS.google;

  const prompt = [
    "Rank the following configured coding-agent models from lowest approximate cost to highest.",
    "Rules:",
    "- Free models (e.g. opencode/*-free, opencode/big-pickle) MUST have cost 0.",
    "- Use approximate USD input+blended cost tier (e.g. 0.10, 0.25, 2.00) or relative tier where lower = cheaper/faster.",
    "- Only include models from the provided list; do not invent new model names.",
    "- Return ONLY a JSON array of objects: [{\"agentType\": \"...\", \"model\": \"...\", \"cost\": 0, \"note\": \"...\"}].",
    "",
    "Configured models:",
    ...configuredGroups.map(
      (g) => `## ${g.agentType}\n${g.lines.filter((l) => !l.trim().startsWith("#")).join("\n")}`,
    ),
  ].join("\n");

  let text = "";
  try {
    const res = await generateText({
      model: google(modelId),
      tools: {
        google_search: google.tools.googleSearch({}),
      },
      prompt,
    });
    text = res.text;
  } catch {
    const res = await generateText({
      model: google(modelId),
      prompt,
    });
    text = res.text;
  }

  const items = extractJsonArray(text);
  if (!items || items.length === 0) {
    throw new Error("Gemini did not return a valid JSON array of cost models");
  }

  const entries: CostModelEntry[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const agentType = String(obj.agentType ?? "").trim() as ConcreteAgentType;
    const model = String(obj.model ?? "").trim();
    const cost = Number(obj.cost);
    const note = typeof obj.note === "string" ? obj.note.trim() : undefined;
    if (!VALID_COST_AGENT_TYPES.includes(agentType) || !model) continue;
    const allowed = allowedByAgent.get(agentType);
    if (allowed && allowed.size > 0 && !allowed.has(model)) continue;
    if (!Number.isFinite(cost) || cost < 0) continue;
    const key = `${agentType}:${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      agentType,
      model,
      cost,
      comment: note || undefined,
      rawLine: "",
    });
  }

  if (entries.length === 0) {
    throw new Error("No valid configured models matched Gemini response");
  }

  // Keep any preset free models at cost 0 if Gemini omitted them.
  for (const fallbackEntry of parseCostModelLines(DEFAULT_COST_MODEL_LINES)) {
    const key = `${fallbackEntry.agentType}:${fallbackEntry.model}`;
    if (!seen.has(key) && fallbackEntry.cost === 0) {
      seen.add(key);
      entries.push(fallbackEntry);
    }
  }

  return formatCostModelEntries(entries);
}

export async function refreshCostModels(options?: {
  force?: boolean;
  isBackground?: boolean;
}): Promise<CostModelsRefreshResult> {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  const apiKey = getGoogleApiKey();
  const settings = await getAppSettings();
  const currentLines = settings.costModels ?? DEFAULT_COST_MODEL_LINES;

  if (!apiKey) {
    return {
      refreshed: false,
      lines: currentLines,
      lastRefreshedAt: settings.costModelsLastRefreshedAt,
      error: "GOOGLE_GENERATIVE_AI_API_KEY is not configured",
    };
  }

  if (!options?.isBackground && !options?.force && settings.costModelsLastRefreshedAt) {
    const elapsed = Date.now() - Date.parse(settings.costModelsLastRefreshedAt);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < COST_MODELS_MANUAL_COOLDOWN_MS) {
      const cooldownRemainingMs = COST_MODELS_MANUAL_COOLDOWN_MS - elapsed;
      return {
        refreshed: false,
        lines: currentLines,
        lastRefreshedAt: settings.costModelsLastRefreshedAt,
        cooldownRemainingMs,
        error: `Please wait ${Math.ceil(cooldownRemainingMs / 1000)}s before refreshing again`,
      };
    }
  }

  activeRefreshPromise = (async () => {
    const nowIso = new Date().toISOString();
    try {
      const nextLines = await generateCostModelsViaGemini(apiKey);
      await updateAppSettings({
        costModels: nextLines,
        costModelsLastRefreshedAt: nowIso,
        costModelsLastRefreshError: undefined,
      });
      return {
        refreshed: true,
        lines: nextLines,
        lastRefreshedAt: nowIso,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await updateAppSettings({
        costModelsLastRefreshError: message,
      });
      return {
        refreshed: false,
        lines: currentLines,
        lastRefreshedAt: settings.costModelsLastRefreshedAt,
        error: message,
      };
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

export async function maybeRefreshCostModelsDaily(): Promise<void> {
  if (!isGoogleCostRefreshConfigured()) return;
  const settings = await getAppSettings();
  if (settings.costModelsAutoRefresh === false) return;

  const lastMs = settings.costModelsLastRefreshedAt
    ? Date.parse(settings.costModelsLastRefreshedAt)
    : 0;
  if (Number.isFinite(lastMs) && lastMs > 0 && Date.now() - lastMs < COST_MODELS_AUTO_REFRESH_INTERVAL_MS) {
    return;
  }

  const result = await refreshCostModels({ isBackground: true });
  if (result.error) {
    console.warn("[cost-models] daily refresh failed:", result.error);
  } else if (result.refreshed) {
    console.log(`[cost-models] daily refresh updated ${parseCostModelLines(result.lines).length} entries`);
  }
}
