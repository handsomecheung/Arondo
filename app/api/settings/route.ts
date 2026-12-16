import { getShowAutomationSessions } from "@/lib/automation";
import { NextRequest, NextResponse } from "next/server";
import { getArondoToken, getRoleByToken, isValidToken } from "@/lib/auth";
import { updateAppSettings, getAppSettings, getSessionArchiveDays, getAutomationSessionRetentionHours, getShowHiddenFiles, getEnableAutomodel, getAgentModelsConfig, type AgentModelsConfig } from "@/lib/store";
import { isAutoAgentExcludable, DEFAULT_AGENT_MODELS } from "@/lib/agentModels";
import { DEFAULT_COST_MODEL_LINES, getCostQuotaScopeStatus, validateCostModelLines, type FreeModelQuotaStatus } from "@/lib/costModels";
import { isGoogleCostRefreshConfigured } from "@/lib/costModelsRefresh";
import { runnerManager } from "@/lib/runner-manager";
import {
  getLlmApiKeyStatus,
  LLM_API_KEY_DEFAULTS,
  LLM_API_KEY_SETTING_KEYS,
  type LlmApiKeySettingKey,
} from "@/lib/llm/config";
import { getWebPushContactEmail, updateWebPushContactEmail } from "@/lib/web-push-server";
import { DEFAULT_RUNNER_DOWNLOAD_URL, getRunnerDownloadUrlError } from "@/lib/runner-update-settings";
import { SERVER_VERSION } from "@/lib/version";

async function getFreeModelQuotaStatus(): Promise<FreeModelQuotaStatus[]> {
  const runners = await runnerManager.getAllKnownRunners();
  return runners
    .filter(
      (runner) =>
        (runner.agents ?? []).includes("opencode")
        || (runner.quotaAgents ?? []).some((agent) => agent.Type === "opencode"),
    )
    .map((runner) => {
      const status = getCostQuotaScopeStatus(runner.id, "opencode:free");
      return {
        runnerId: runner.id,
        runnerName: runner.name,
        connected: Boolean(runner.connected),
        ...status,
      };
    });
}

export async function GET(request: NextRequest) {
  const token = getArondoToken(request);
  if (!isValidToken(token)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sessionArchiveDays = await getSessionArchiveDays();
  const automationSessionRetentionHours = await getAutomationSessionRetentionHours();
  const showHiddenFiles = await getShowHiddenFiles();
  const showAutomationSessions = await getShowAutomationSessions();
  const enableAutomodel = await getEnableAutomodel();
  const agentModels = await getAgentModelsConfig();
  const webPushContactEmail = await getWebPushContactEmail();
  const appSettings = await getAppSettings();
  const llmApiKeys = getLlmApiKeyStatus(appSettings.llmApiKeys ?? {});
  const costModelsFreeQuota = await getFreeModelQuotaStatus();

  return NextResponse.json({
    sessionArchiveDays,
    automationSessionRetentionHours,
    showHiddenFiles,
    showAutomationSessions,
    enableAutomodel,
    version: SERVER_VERSION,
    runnerDownloadUrl: appSettings.runnerDownloadUrl ?? DEFAULT_RUNNER_DOWNLOAD_URL,
    llmApiKeys,
    agentModels,
    webPushContactEmail,
    costModels: appSettings.costModels ?? DEFAULT_COST_MODEL_LINES,
    costModelsAutoRefresh: appSettings.costModelsAutoRefresh ?? true,
    costModelsLastRefreshedAt: appSettings.costModelsLastRefreshedAt,
    costModelsLastRefreshError: appSettings.costModelsLastRefreshError,
    costModelsGoogleConfigured: isGoogleCostRefreshConfigured(),
    costModelsFreeQuota,
  });
}

export async function POST(request: NextRequest) {
  const token = getArondoToken(request);
  const role = getRoleByToken(token);
  if (role !== "admin") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  }

  const {
    sessionArchiveDays,
    automationSessionRetentionHours,
    showHiddenFiles,
    showAutomationSessions,
    enableAutomodel,
    llmApiKeys,
    agentModels,
    costModels,
    costModelsAutoRefresh,
    webPushContactEmail,
    runnerDownloadUrl,
  } = await request.json();
  if (runnerDownloadUrl !== undefined) {
    const error = getRunnerDownloadUrlError(runnerDownloadUrl);
    if (error) return NextResponse.json({ error }, { status: 400 });
  }
  if (sessionArchiveDays !== undefined) {
    if (typeof sessionArchiveDays !== "number" || !Number.isFinite(sessionArchiveDays) || sessionArchiveDays < 1) {
      return NextResponse.json({ error: "sessionArchiveDays must be a positive number" }, { status: 400 });
    }
  }
  if (automationSessionRetentionHours !== undefined) {
    if (typeof automationSessionRetentionHours !== "number" || !Number.isFinite(automationSessionRetentionHours) || automationSessionRetentionHours <= 0) {
      return NextResponse.json({ error: "automationSessionRetentionHours must be a positive number" }, { status: 400 });
    }
  }
  if (showHiddenFiles !== undefined && typeof showHiddenFiles !== "boolean") {
    return NextResponse.json({ error: "showHiddenFiles must be a boolean" }, { status: 400 });
  }
  if (showAutomationSessions !== undefined && typeof showAutomationSessions !== "boolean") {
    return NextResponse.json({ error: "showAutomationSessions must be a boolean" }, { status: 400 });
  }
  if (enableAutomodel !== undefined && typeof enableAutomodel !== "boolean") {
    return NextResponse.json({ error: "enableAutomodel must be a boolean" }, { status: 400 });
  }
  if (costModelsAutoRefresh !== undefined && typeof costModelsAutoRefresh !== "boolean") {
    return NextResponse.json({ error: "costModelsAutoRefresh must be a boolean" }, { status: 400 });
  }
  if (costModels !== undefined) {
    if (!Array.isArray(costModels) || !costModels.every((m: unknown) => typeof m === "string")) {
      return NextResponse.json({ error: "costModels must be an array of strings" }, { status: 400 });
    }
    const costErr = validateCostModelLines(costModels);
    if (costErr) {
      return NextResponse.json({ error: `Invalid costModels: ${costErr}` }, { status: 400 });
    }
  }
  if (llmApiKeys !== undefined && (typeof llmApiKeys !== "object" || llmApiKeys === null || Array.isArray(llmApiKeys))) {
    return NextResponse.json({ error: "llmApiKeys must be an object" }, { status: 400 });
  }
  if (agentModels !== undefined) {
    if (typeof agentModels !== "object" || agentModels === null || Array.isArray(agentModels)) {
      return NextResponse.json({ error: "agentModels must be an object" }, { status: 400 });
    }
    if ("antigravity" in agentModels) {
      const agy = agentModels.antigravity;
      if (typeof agy !== "object" || agy === null || Array.isArray(agy)) {
        return NextResponse.json({ error: "agentModels.antigravity must be an object" }, { status: 400 });
      }
      for (const grp of ["gemini", "other"] as const) {
        if (grp in agy) {
          const cfg = agy[grp];
          if (typeof cfg !== "object" || cfg === null || Array.isArray(cfg)) {
            return NextResponse.json({ error: `agentModels.antigravity.${grp} must be an object` }, { status: 400 });
          }
          if (cfg.defaultModel !== undefined && typeof cfg.defaultModel !== "string") {
            return NextResponse.json({ error: `agentModels.antigravity.${grp}.defaultModel must be a string` }, { status: 400 });
          }
          if (cfg.availableModels !== undefined && (!Array.isArray(cfg.availableModels) || !cfg.availableModels.every((m: unknown) => typeof m === "string"))) {
            return NextResponse.json({ error: `agentModels.antigravity.${grp}.availableModels must be an array of strings` }, { status: 400 });
          }
        }
      }
    }
    for (const agent of ["claude", "codex", "opencode", "pi"] as const) {
      if (agent in agentModels) {
        const cfg = agentModels[agent];
        if (typeof cfg !== "object" || cfg === null || Array.isArray(cfg)) {
          return NextResponse.json({ error: `agentModels.${agent} must be an object` }, { status: 400 });
        }
        if (cfg.defaultModel !== undefined && typeof cfg.defaultModel !== "string") {
          return NextResponse.json({ error: `agentModels.${agent}.defaultModel must be a string` }, { status: 400 });
        }
        if (cfg.availableModels !== undefined && (!Array.isArray(cfg.availableModels) || !cfg.availableModels.every((m: unknown) => typeof m === "string"))) {
          return NextResponse.json({ error: `agentModels.${agent}.availableModels must be an array of strings` }, { status: 400 });
        }
      }
    }
  }

  if (agentModels?.opencode?.freeModels !== undefined &&
    (!Array.isArray(agentModels.opencode.freeModels) || !agentModels.opencode.freeModels.every((m: unknown) => typeof m === "string"))) {
    return NextResponse.json({ error: "agentModels.opencode.freeModels must be an array of strings" }, { status: 400 });
  }
  if (agentModels?.autoAgentExcluded !== undefined &&
    (!Array.isArray(agentModels.autoAgentExcluded) || !agentModels.autoAgentExcluded.every(isAutoAgentExcludable))) {
    return NextResponse.json({ error: "agentModels.autoAgentExcluded must be an array of agy, claude, codex, or opencode" }, { status: 400 });
  }

  const patch: {
    runnerDownloadUrl?: string;
    sessionArchiveDays?: number;
    automationSessionRetentionHours?: number;
    showHiddenFiles?: boolean;
    showAutomationSessions?: boolean;
    costModels?: string[];
    costModelsAutoRefresh?: boolean;
    enableAutomodel?: boolean;
    llmApiKeys?: Partial<Record<LlmApiKeySettingKey, string | undefined>>;
    agentModels?: AgentModelsConfig;
  } = {};
  if (runnerDownloadUrl !== undefined) patch.runnerDownloadUrl = runnerDownloadUrl.trim();
  if (sessionArchiveDays !== undefined) patch.sessionArchiveDays = sessionArchiveDays;
  if (automationSessionRetentionHours !== undefined) patch.automationSessionRetentionHours = automationSessionRetentionHours;
  if (showHiddenFiles !== undefined) patch.showHiddenFiles = showHiddenFiles;
  if (showAutomationSessions !== undefined) patch.showAutomationSessions = showAutomationSessions;
  if (enableAutomodel !== undefined) patch.enableAutomodel = enableAutomodel;
  if (llmApiKeys !== undefined) {
    const current = await getAppSettings();
    const next = { ...(current.llmApiKeys ?? {}) };
    for (const key of LLM_API_KEY_SETTING_KEYS) {
      if (!(key in llmApiKeys)) continue;
      const value = llmApiKeys[key];
      const defaultEnvVar = LLM_API_KEY_DEFAULTS[key];
      if (value === null || value === "") {
        next[key] = defaultEnvVar;
      } else if (typeof value === "string") {
        next[key] = value.trim() || defaultEnvVar;
      } else if (value !== undefined) {
        return NextResponse.json({ error: `${key} must be a string or null` }, { status: 400 });
      }
    }
    patch.llmApiKeys = next;
  }
  if (agentModels !== undefined) {
    const current = await getAgentModelsConfig();
    const agyInput = agentModels.antigravity;
    const next: AgentModelsConfig = {
      antigravity: {
        gemini: {
          defaultModel: agyInput?.gemini?.defaultModel !== undefined
            ? agyInput.gemini.defaultModel.trim()
            : current.antigravity.gemini.defaultModel,
          availableModels: Array.isArray(agyInput?.gemini?.availableModels)
            ? agyInput.gemini.availableModels.map((m: string) => m.trim()).filter(Boolean)
            : current.antigravity.gemini.availableModels,
        },
        other: {
          defaultModel: agyInput?.other?.defaultModel !== undefined
            ? agyInput.other.defaultModel.trim()
            : current.antigravity.other.defaultModel,
          availableModels: Array.isArray(agyInput?.other?.availableModels)
            ? agyInput.other.availableModels.map((m: string) => m.trim()).filter(Boolean)
            : current.antigravity.other.availableModels,
        },
      },
      claude: {
        defaultModel: agentModels.claude?.defaultModel !== undefined
          ? agentModels.claude.defaultModel.trim()
          : current.claude.defaultModel,
        availableModels: Array.isArray(agentModels.claude?.availableModels)
          ? agentModels.claude.availableModels.map((m: string) => m.trim()).filter(Boolean)
          : current.claude.availableModels,
      },
      codex: {
        defaultModel: agentModels.codex?.defaultModel !== undefined
          ? agentModels.codex.defaultModel.trim()
          : current.codex.defaultModel,
        availableModels: Array.isArray(agentModels.codex?.availableModels)
          ? agentModels.codex.availableModels.map((m: string) => m.trim()).filter(Boolean)
          : current.codex.availableModels,
      },
      pi: {
        defaultModel: agentModels.pi?.defaultModel !== undefined
          ? agentModels.pi.defaultModel.trim()
          : current.pi?.defaultModel ?? DEFAULT_AGENT_MODELS.pi.defaultModel,
        availableModels: Array.isArray(agentModels.pi?.availableModels)
          ? agentModels.pi.availableModels.map((m: string) => m.trim()).filter(Boolean)
          : current.pi?.availableModels ?? DEFAULT_AGENT_MODELS.pi.availableModels,
      },
    };
    next.opencode = {
      freeModels: agentModels.opencode?.freeModels?.map((m: string) => m.trim()).filter(Boolean) ?? current.opencode?.freeModels,
      defaultModel: agentModels.opencode?.defaultModel?.trim() ?? current.opencode?.defaultModel,
      availableModels: agentModels.opencode?.availableModels?.map((m: string) => m.trim()).filter(Boolean) ?? current.opencode?.availableModels,
    };
    next.autoAgentExcluded = agentModels.autoAgentExcluded !== undefined
      ? agentModels.autoAgentExcluded.filter(isAutoAgentExcludable)
      : current.autoAgentExcluded ?? [];
    patch.agentModels = next;
  }
  if (costModels !== undefined) {
    patch.costModels = costModels.map((line: string) => line.trim()).filter(Boolean);
    if (costModelsAutoRefresh === undefined) {
      patch.costModelsAutoRefresh = false;
    }
  }
  if (costModelsAutoRefresh !== undefined) {
    patch.costModelsAutoRefresh = costModelsAutoRefresh;
  }

  let nextContactEmail: string | undefined;
  if (webPushContactEmail !== undefined) {
    if (typeof webPushContactEmail !== "string") {
      return NextResponse.json({ error: "webPushContactEmail must be a string" }, { status: 400 });
    }
    nextContactEmail = await updateWebPushContactEmail(webPushContactEmail);
  } else {
    nextContactEmail = await getWebPushContactEmail();
  }

  const updated = await updateAppSettings(patch);
  const status = getLlmApiKeyStatus(updated.llmApiKeys ?? {});
  const costModelsFreeQuota = await getFreeModelQuotaStatus();
  return NextResponse.json({
    ...updated,
    runnerDownloadUrl: updated.runnerDownloadUrl ?? DEFAULT_RUNNER_DOWNLOAD_URL,
    enableAutomodel: updated.enableAutomodel !== undefined ? updated.enableAutomodel : false,
    llmApiKeys: status,
    agentModels: updated.agentModels || (await getAgentModelsConfig()),
    costModels: updated.costModels ?? DEFAULT_COST_MODEL_LINES,
    costModelsAutoRefresh: updated.costModelsAutoRefresh ?? true,
    costModelsLastRefreshedAt: updated.costModelsLastRefreshedAt,
    costModelsLastRefreshError: updated.costModelsLastRefreshError,
    costModelsGoogleConfigured: isGoogleCostRefreshConfigured(),
    costModelsFreeQuota,
    webPushContactEmail: nextContactEmail,
  });
}
