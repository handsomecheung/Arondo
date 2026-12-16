import type { AgentModelsConfig, AutoAgentExcludable } from "./agentModels";
import type { ConcreteAgentType } from "./agents";

export interface CostModelEntry {
  agentType: ConcreteAgentType;
  model: string;
  cost: number;
  comment?: string;
  rawLine: string;
}

export const VALID_COST_AGENT_TYPES: readonly ConcreteAgentType[] = [
  "antigravity",
  "claude",
  "codex",
  "opencode",
  "pi",
];

export const DEFAULT_COST_MODEL_LINES: string[] = [
  "# Format: <agentType> | <model> | <approxCost> # optional note",
  "opencode | opencode/deepseek-v4.1-flash-free | 0 # Free tier",
  "opencode | opencode/hy4-flash-free | 0 # Free tier",
  "opencode | opencode/mimo-v2.6-flash-free | 0 # Free tier",
  "opencode | opencode/flint-40b-free | 0 # Free tier",
  "opencode | opencode/nemotron-3.5-lightning-free | 0 # Free tier",
  "opencode | opencode/nemotron-3.5-super-vl-free | 0 # Free tier",
  "opencode | opencode/iceman-free | 0 # Free tier",
  "opencode | opencode/big-pickle | 0 # Free tier",
  "opencode | opencode/seaglass-alpha-free | 0 # Free tier",
  "opencode | opencode/tidepool-alpha-free | 0 # Free tier",
  "claude | haiku | 0.10 # Haiku 5.5 · $0.10/$0.50 per Mtok",
  "codex | gpt-6-luna | 0.15 # Fast and affordable model for easier tasks",
  "codex | gpt-5.6-luna | 0.15 # Older fast and efficient model",
  "antigravity | Gemini 4 Hydrogen (Low) | 0.20 # High-throughput execution model for quick script runs",
  "antigravity | Gemini 4 Hydrogen (Medium) | 0.25 # Fast execution engine for tool use and multi-step changes",
  "opencode | opencode-go/qwen3.8-flash | 0.25 # Go plan · lower token prices than 3.8 Max",
  "opencode | opencode-go/glm-5.3-flash | 0.25 # Go plan · fast flash tier",
  "opencode | opencode-go/minimax-m3.1-flash | 0.25 # Go plan · fast flash tier",
  "opencode | opencode-go/gpt-6-luna | 0.25 # Go plan · lower token prices than 5.6 Luna",
  "antigravity | Gemini 4 Carbon (Low) | 0.40 # High-performance workhorse with low thinking",
  "pi | litellm/balanced-model | 0.50 # LiteLLM balanced model",
  "claude | sonnet | 2.00 # Sonnet 5.5 · $2/$10 per Mtok",
  "codex | gpt-6-sol | 2.00 # Standard workhorse model",
  "claude | opus | 4.00 # Opus 5.5 · $4/$20 per Mtok",
];

const COST_FIRST_QUOTA_CACHE_TTL_MS = 30 * 60 * 1000;

type ProcessWithCostQuotaCache = typeof process & {
  __arondoCostQuotaScopeCache?: Map<string, number>;
};

// Use `process` so server.ts and Turbopack API routes share the cache.
function getExhaustedScopeCache(): Map<string, number> {
  const proc = process as ProcessWithCostQuotaCache;
  if (!proc.__arondoCostQuotaScopeCache) {
    proc.__arondoCostQuotaScopeCache = new Map();
  }
  return proc.__arondoCostQuotaScopeCache;
}

export function getCostQuotaScope(
  agentType: ConcreteAgentType,
  model: string,
  agentModels?: AgentModelsConfig,
): string {
  if (agentType === "opencode") {
    return model.startsWith("opencode/") ? "opencode:free" : "opencode:go";
  }
  if (agentType === "antigravity") {
    const otherModels = agentModels?.antigravity?.other?.availableModels ?? [];
    const isOther =
      otherModels.some((line) => line.split("#")[0].trim() === model) ||
      /^(?:Claude|GPT-OSS)/i.test(model);
    return isOther ? "antigravity:other" : "antigravity:gemini";
  }
  return agentType;
}

export function agentTypeToBinaryName(agentType: ConcreteAgentType): AutoAgentExcludable {
  return agentType === "antigravity" ? "agy" : agentType;
}

export function markCostQuotaScopeExhausted(
  runnerId: string | undefined,
  scope: string,
  ttlMs = COST_FIRST_QUOTA_CACHE_TTL_MS,
): void {
  const key = `${runnerId || "global"}:${scope}`;
  getExhaustedScopeCache().set(key, Date.now() + ttlMs);
}

export interface CostQuotaScopeStatus {
  exhausted: boolean;
  resetsAt?: number;
}

export interface FreeModelQuotaStatus extends CostQuotaScopeStatus {
  runnerId: string;
  runnerName: string;
  connected: boolean;
}

export function getCostQuotaScopeStatus(
  runnerId: string | undefined,
  scope: string,
  now = Date.now(),
): CostQuotaScopeStatus {
  const cache = getExhaustedScopeCache();
  const key = `${runnerId || "global"}:${scope}`;
  const expiresAt = cache.get(key);
  if (expiresAt === undefined) return { exhausted: false };
  if (now >= expiresAt) {
    cache.delete(key);
    return { exhausted: false };
  }
  return { exhausted: true, resetsAt: expiresAt };
}

export function isCostQuotaScopeExhausted(
  runnerId: string | undefined,
  scope: string,
): boolean {
  return getCostQuotaScopeStatus(runnerId, scope).exhausted;
}

export function clearCostQuotaScopeCache(): void {
  getExhaustedScopeCache().clear();
}

export function parseCostModelLine(
  line: string,
): { entry: CostModelEntry | null; error?: string } {
  const hashIdx = line.indexOf("#");
  const comment = hashIdx >= 0 ? line.slice(hashIdx + 1).trim() || undefined : undefined;
  const body = (hashIdx >= 0 ? line.slice(0, hashIdx) : line).trim();
  if (!body) {
    return { entry: null };
  }

  const parts = body.split("|").map((p) => p.trim());
  if (parts.length !== 3) {
    return {
      entry: null,
      error: `Invalid format "${body}". Expected "<agentType> | <model> | <cost>"`,
    };
  }

  const [rawAgent, model, rawCost] = parts;
  const agentType = rawAgent as ConcreteAgentType;
  if (!VALID_COST_AGENT_TYPES.includes(agentType)) {
    return {
      entry: null,
      error: `Unknown agentType "${rawAgent}" (expected one of: ${VALID_COST_AGENT_TYPES.join(", ")})`,
    };
  }
  if (!model) {
    return { entry: null, error: `Missing model name in "${body}"` };
  }
  const cost = Number(rawCost);
  if (!Number.isFinite(cost) || cost < 0) {
    return { entry: null, error: `Invalid non-negative cost "${rawCost}" in "${body}"` };
  }

  return {
    entry: {
      agentType,
      model,
      cost,
      comment,
      rawLine: line,
    },
  };
}

export function validateCostModelLines(lines: string[]): string | null {
  for (let i = 0; i < lines.length; i++) {
    const { error } = parseCostModelLine(lines[i]);
    if (error) {
      return `Line ${i + 1}: ${error}`;
    }
  }
  return null;
}

export function parseCostModelLines(lines?: string[] | null): CostModelEntry[] {
  const source = Array.isArray(lines) ? lines : DEFAULT_COST_MODEL_LINES;
  const parsed: CostModelEntry[] = [];
  const seen = new Set<string>();
  for (const line of source) {
    const { entry } = parseCostModelLine(line);
    if (!entry) continue;
    const key = `${entry.agentType}:${entry.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push(entry);
  }
  return parsed.sort((a, b) => a.cost - b.cost);
}

export function formatCostModelEntries(entries: CostModelEntry[]): string[] {
  return [
    "# Format: <agentType> | <model> | <approxCost> # optional note",
    ...entries
      .slice()
      .sort((a, b) => a.cost - b.cost)
      .map((entry) => {
        const comment = entry.comment ? ` # ${entry.comment}` : "";
        return `${entry.agentType} | ${entry.model} | ${entry.cost}${comment}`;
      }),
  ];
}
