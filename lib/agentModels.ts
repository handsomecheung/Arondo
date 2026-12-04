export interface AgentModelConfig {
  defaultModel?: string;
  availableModels?: string[];
}

export interface OpencodeModelsConfig extends AgentModelConfig {
  freeModels?: string[];
}

export interface AntigravityModelsConfig {
  gemini: AgentModelConfig;
  other: AgentModelConfig;
}

export const AUTO_AGENT_EXCLUDABLE = ["agy", "claude", "codex", "opencode", "pi"] as const;

export type AutoAgentExcludable = (typeof AUTO_AGENT_EXCLUDABLE)[number];

export function isAutoAgentExcludable(value: unknown): value is AutoAgentExcludable {
  return typeof value === "string" && (AUTO_AGENT_EXCLUDABLE as readonly string[]).includes(value);
}

export interface AgentModelsConfig {
  antigravity: AntigravityModelsConfig;
  claude: AgentModelConfig;
  codex: AgentModelConfig;
  opencode?: OpencodeModelsConfig;
  pi?: AgentModelConfig;
  autoAgentExcluded?: AutoAgentExcludable[];
}

export const DEFAULT_AGENT_MODELS: AgentModelsConfig & { opencode: OpencodeModelsConfig; pi: AgentModelConfig } = {
  pi: {
    defaultModel: "litellm/balanced-model",
    availableModels: [
      "litellm/balanced-model # LiteLLM balanced model",
    ],
  },
  opencode: {
    defaultModel: "opencode-go/minimax-m3",
    freeModels: [
      "opencode/big-pickle",
      "opencode/deepseek-v4.1-flash-free",
      "opencode/flint-40b-free",
      "opencode/hy4-flash-free",
      "opencode/iceman-free",
      "opencode/mimo-v2.6-flash-free",
      "opencode/nemotron-3.5-lightning-free",
      "opencode/nemotron-3.5-super-vl-free",
      "opencode/seaglass-alpha-free",
      "opencode/tidepool-alpha-free",
      "# opencode-go/iceman-contributor-free # Requires enabling \"Allow paid endpoints that train on request data\"",
      "# opencode-go/beam-contributor # Requires enabling \"Allow paid endpoints that train on request data\"",
    ],
    availableModels: [
      "opencode-go/claude-haiku-5-5 # Image and PDF input; 1M context; optional adaptive thinking",
      "opencode-go/deepseek-v4-pro # Text-only; 1M context; high/max reasoning; requires Global region access",
      "opencode-go/deepseek-v4.1-flash # Image input; 1M context; low/high/max reasoning; requires Global region access",
      "opencode-go/gemini-4-argon # Image, video, audio and PDF input; 1M context; low/medium/high thinking",
      "opencode-go/glm-5.2 # Text-only; 1M context; high/max reasoning",
      "opencode-go/glm-5.3 # Text-only; 1M context; low/high/max reasoning",
      "opencode-go/glm-5.3-flash # Image and video input; 1M context; low/high/max reasoning",
      "opencode-go/gpt-5.6-luna # Image and PDF input; 1.05M context; reasoning from none to max",
      "opencode-go/gpt-6-luna # Image and PDF input; 1.05M context; reasoning from none to max; lower token prices than 5.6 Luna",
      "opencode-go/grok-4.7 # Image and PDF input; 500K context; up to 500K output; adjustable reasoning",
      "opencode-go/hy3 # Text-only; 256K context; none/low/high reasoning",
      "opencode-go/hy4-preview # Preview; text-only; 1.024M context; none/high reasoning",
      "opencode-go/kimi-k2.7-code # Image and video input; 262K context and output; no named reasoning variants",
      "opencode-go/kimi-k3 # Image and video input; 1M context; max reasoning variant",
      "opencode-go/kimi-k3.1-pro # Image and video input; 1M context; low/high/max reasoning",
      "opencode-go/longcat-2.0 # Text-only; 1M context; no named reasoning variants",
      "opencode-go/mimo-v2.5 # Image, audio and video input; 1M context; no named reasoning variants",
      "opencode-go/mimo-v2.5-pro # Text-only; 1M context; no named reasoning variants",
      "opencode-go/mimo-v2.6-flash # Image, audio and video input; 1M context; no named reasoning variants",
      "opencode-go/mimo-v2.6-pro # Image, audio and video input; 1M context; no named reasoning variants",
      "opencode-go/minimax-m3 # Image and video input; 1M context; thinking can be enabled or disabled",
      "opencode-go/minimax-m3.1-flash # Image and video input; 1M context; up to 512K output; adjustable reasoning",
      "opencode-go/muse-spark-1.2-contributor # Image, video, PDF and audio input; 1M context; requires permission for paid endpoints that train on request data",
      "opencode-go/muse-spark-1.3-contributor # Image, video, PDF and audio input; 1M context; requires permission for paid endpoints that train on request data",
      "opencode-go/qwen3.7-plus # Image and video input; 1M context; optional thinking with high/max budgets",
      "opencode-go/qwen3.8-flash # Image and video input; 1M context; optional adaptive thinking; lower token prices than 3.8 Max",
      "opencode-go/qwen3.8-max # Image and video input; 1M context; optional adaptive thinking",
      "opencode-go/step-5-preview # Preview; image and video input; 1M context; low/medium/high reasoning",
    ],
  },
  antigravity: {
    gemini: {
      defaultModel: "Gemini 3.8 Flash (Medium)",
      availableModels: [
        "Gemini 4 Neon (Low) # Frontier flagship with low thinking for quick queries",
        "Gemini 4 Neon (Medium) # Frontier flagship balanced for complex tasks and architecture",
        "Gemini 4 Neon (High) # Frontier flagship with deep reasoning for tough bugs and refactoring",
        "Gemini 4 Neon (XHigh) # Frontier flagship with maximum reasoning for hardest problems",
        "Gemini 4 Carbon (Low) # High-performance workhorse with low thinking for simple edits",
        "Gemini 4 Carbon (Medium) # Balanced workhorse for everyday feature development",
        "Gemini 4 Carbon (High) # Workhorse with deep reasoning for complex implementations",
        "Gemini 4 Argon (Low) # Fast and lightweight option for simple requests",
        "Gemini 4 Argon (Medium) # Efficient pragmatic model for code review and routine tasks",
        "Gemini 4 Argon (High) # Best for complex tasks with deep reasoning in Gemini 4",
        "Gemini 4 Hydrogen (Low) # High-throughput execution model for quick script runs",
        "Gemini 4 Hydrogen (Medium) # Fast execution engine for tool use and multi-step changes",
        "Gemini 4 Hydrogen (High) # High-throughput execution engine with deep reasoning",
        "Gemini 4 Hydrogen (XHigh) # Maximum reasoning high-throughput execution model",
        "Orchestrator (Neon) # Frontier planner with Neon and fast Hydrogen execution",
        "Orchestrator (Carbon) # Balanced planner with Carbon for end-to-end features",
        "Orchestrator (Argon) # Lightweight planner with Argon for rapid iterative tasks",
        "Gemini 3.8 Flash (Low) # Fastest lightweight model with low thinking",
        "Gemini 3.8 Flash (Medium) # Default fast, cost-effective option for light tasks",
        "Gemini 3.8 Flash (High) # Flash model with high thinking for budget-friendly logic",
      ],
    },
    other: {
      defaultModel: "Claude Sonnet 5.5 (Medium)",
      availableModels: [
        "Claude Opus 5.5 (Low) # Anthropic Opus with low thinking for quick answers",
        "Claude Opus 5.5 (Medium) # Most capable Anthropic model for everyday, complex tasks",
        "Claude Opus 5.5 (High) # Deep reasoning Opus 5.5 for hardest architecture and debugging",
        "Claude Sonnet 5.5 (Low) # Efficient Anthropic model with low thinking",
        "Claude Sonnet 5.5 (Medium) # Default recommended Sonnet 5.5 for routine tasks",
        "Claude Sonnet 5.5 (High) # High thinking Sonnet 5.5 for complex code generation",
        "GPT-OSS 120B (Medium) # Open-weight model option for general tasks",
      ],
    },
  },
  claude: {
    defaultModel: "opus",
    availableModels: [
      "opus # Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok",
      "fable # Fable 5.1 · Most capable for your hardest and longest-running tasks · $10/$50 per Mtok",
      "sonnet # Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok",
      "haiku # Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)",
    ],
  },
  codex: {
    defaultModel: "gpt-6-sol",
    availableModels: [
      "gpt-6.1-sol # Latest workhorse model for coding and everyday work.",
      "gpt-6-astra # Frontier intelligence for the most demanding work.",
      "gpt-6-sol # Previous generation workhorse model.",
      "gpt-6-luna # Fast and affordable model for easier tasks.",
      "gpt-5.6-sol # Older generation workhorse model.",
      "gpt-5.6-terra # Older balanced model for straightforward work.",
      "gpt-5.6-luna # Older fast and efficient model.",
    ],
  },
};

/**
 * Returns a fresh copy of the default agent models configuration.
 */
export function getDefaultAgentModels(): AgentModelsConfig {
  return JSON.parse(JSON.stringify(DEFAULT_AGENT_MODELS));
}

/**
 * Parses a single model name string, stripping comments starting with `#`,
 * trimming whitespace, and returning null if the result is empty.
 */
export function parseModelLine(line?: string | null): string | null {
  if (!line) return null;
  const hashIdx = line.indexOf("#");
  const cleaned = (hashIdx >= 0 ? line.slice(0, hashIdx) : line).trim();
  return cleaned || null;
}

/**
 * Parses an array of model lines, removing comment lines, inline comments,
 * and empty entries.
 */
export function parseModelList(models?: string[] | null): string[] {
  if (!Array.isArray(models)) return [];
  return models
    .map((m) => parseModelLine(m))
    .filter((m): m is string => m !== null);
}

// OpenCode uses an attached #variant; comments must start after whitespace.
export function parseOpencodeModelLine(line?: string | null): string | null {
  return line?.replace(/(^|\s)#.*$/, "").trim() || null;
}

export function parseOpencodeModelList(models?: string[]): string[] {
  return (models ?? []).map(parseOpencodeModelLine).filter((model): model is string => model !== null);
}

export function isFreeOpencodeModel(line: string): boolean {
  const model = parseOpencodeModelLine(line)?.split("#")[0];
  return !!model && /^opencode(?:-go)?\/(?:big-pickle|[^/]+-free)$/.test(model);
}

export function isOpencodeFreeModel(
  model?: string | null,
  config?: OpencodeModelsConfig | null,
): boolean {
  const parsed = parseOpencodeModelLine(model)?.split("#")[0];
  if (!parsed) return false;
  if (isFreeOpencodeModel(parsed)) return true;
  return parseOpencodeModelList(config?.freeModels).some((entry) => entry.split("#")[0] === parsed);
}

export function getOpencodeModelGroups(config?: OpencodeModelsConfig | null, options?: { freeOnly?: boolean }) {
  const available = config?.availableModels ?? DEFAULT_AGENT_MODELS.opencode.availableModels ?? [];
  const defaults = DEFAULT_AGENT_MODELS.opencode.freeModels ?? [];
  const seen = new Set<string>();
  const seenComments = new Set<string>();
  const free = [
    ...(config?.freeModels ?? []),
    ...available.filter(isFreeOpencodeModel),
    ...(config?.freeModels === undefined
      ? defaults
      : config.freeModels.length > 0
        ? defaults.filter((line) => line.trim().startsWith("#"))
        : []),
  ]
    .filter((line) => {
      const model = parseOpencodeModelLine(line);
      // Preserve comment-only lines so Admin Settings keeps commented entries visible.
      if (!model) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("#") || seenComments.has(trimmed)) return false;
        const commentedModel = parseOpencodeModelLine(trimmed.replace(/^#\s*/, ""));
        if (commentedModel && seen.has(commentedModel)) return false;
        seenComments.add(trimmed);
        return true;
      }
      if (seen.has(model)) return false;
      seen.add(model);
      return true;
    });
  if (options?.freeOnly) {
    const freeModels = free.filter((line) => {
      const model = parseOpencodeModelLine(line);
      return !!model && model.startsWith("opencode/");
    });
    return [
      { name: "Free", key: "Free", models: freeModels },
    ];
  }
  return [
    { name: "Go / Pay-as-you-go", key: "", models: available.filter((line) => !isFreeOpencodeModel(line) && !seen.has(parseOpencodeModelLine(line) ?? "")) },
    { name: "Free", key: "Free", models: free },
  ];
}

export function mergeOpencodeModels(config?: OpencodeModelsConfig): OpencodeModelsConfig {
  return {
    defaultModel: config?.defaultModel ?? DEFAULT_AGENT_MODELS.opencode.defaultModel,
    availableModels: Array.isArray(config?.availableModels) ? config.availableModels : DEFAULT_AGENT_MODELS.opencode.availableModels,
    freeModels: Array.isArray(config?.freeModels) ? config.freeModels : DEFAULT_AGENT_MODELS.opencode.freeModels,
  };
}
