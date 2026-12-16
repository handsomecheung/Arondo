import type { AgentModelsConfig } from "@/lib/store";
import type { FreeModelQuotaStatus } from "@/lib/costModels";
export interface AdminSettingsData {
  runnerDownloadUrl?: string;
  sessionArchiveDays: number;
  automationSessionRetentionHours: number;
  showHiddenFiles?: boolean;
  showAutomationSessions?: boolean;
  enableAutomodel?: boolean;
  agentModels?: AgentModelsConfig;
  costModels?: string[];
  costModelsAutoRefresh?: boolean;
  costModelsLastRefreshedAt?: string;
  costModelsLastRefreshError?: string;
  costModelsGoogleConfigured?: boolean;
  costModelsFreeQuota?: FreeModelQuotaStatus[];
  webPushContactEmail?: string;
  llmApiKeys?: Record<
    | "ENV_TYPESAFE_API_KEY"
    | "ENV_ANTHROPIC_API_KEY"
    | "ENV_OPENAI_API_KEY"
    | "ENV_GOOGLE_GENERATIVE_AI_API_KEY"
    | "ENV_GOOGLE_TTS_API_KEY",
    {
      configured: boolean;
      envVarName: string;
      customEnvVarName?: string;
      source: "env" | "none";
    }
  >;
}

export interface Runner {
  id: string;
  name: string;
  hostname: string;
  ip?: string;
  os: string;
  arch: string;
  connected: boolean;
  version?: string;
  capabilities?: string[];
  agents?: string[];
  lastSeenAt?: number;
  allowedUserTokenUuids?: string[];
  syncGlobalRules?: boolean;
}
export interface TokenInfo {
  uuid: string;
  name: string;
  type: "admin" | "user";
  color?: string;
  tokenPrefix?: string;
}
