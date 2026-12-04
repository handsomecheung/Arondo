import type { AutoModelEffort } from "@/lib/llm/automodel/types";

export type SessionStatus = "idle" | "running" | "script-running" | "done" | "needs_attention" | "error";

export type TodoTriggerKind = "manual" | "codebaseReady" | "afterSession" | "quotaAvailable" | "at";

export interface TodoTrigger {
  kind: TodoTriggerKind;
  timestamp?: number;
  agentType?: string;
  agyQuotaGroup?: "gemini" | "other";
  reason?: "quotaRetry";
}

export interface Session {
  id: string;
  name?: string;
  status: SessionStatus;
  agentType: string;
  repoPath: string;
  projectId?: string;
  runnerId: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
  pinnedAt?: string;
  lastViewedAt?: string;
  completedAt?: string;
  pendingTodoMessageIds?: string[];
  pendingTodoTrigger?: TodoTriggerKind;
  tokenUuid?: string;
  model?: string;
  freeModelsFirst?: boolean;
  once?: boolean;
  noProject?: boolean;
  automation?: boolean;
}

export interface Project {
  id: string;
  repoPath: string;
  runnerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Runner {
  id: string;
  name: string;
  hostname: string;
  os: string;
  arch: string;
  connected: boolean;
  version?: string;
  capabilities?: string[];
  agents?: string[];
  allowedUserTokenUuids?: string[];
}

export interface Message {
  id: string;
  sessionId: string;
  role: "user" | "agent" | "system";
  content: string;
  type?: string;
  parentId?: string;
  resolvedAgentType?: string;
  resolvedModel?: string;
  resolvedEffort?: AutoModelEffort;
  usedFreeModelsFirst?: boolean;
  prompt?: string;
  createdAt: string;
  todoStatus?: "pending" | "triggered" | "done" | "failed" | "cancelled" | "expired";
  todoTrigger?: TodoTrigger;
  todoResultMessageId?: string;
  todoError?: string;
  tokenUuid?: string;
  userName?: string;
  userColor?: string;
  projectId?: string;
  detachedKind?: "review" | "btw";
  agentSessionKey?: string;
  deleted?: boolean;
  waitingForInput?: boolean;
  exitCode?: number;
  rawExitCode?: number;
  statusOverride?: boolean;
  failureKind?: string;
  overrideReason?: string;
  files?: Array<{ name: string; serverFilename?: string; size?: number; mimeType?: string }>;
}

export interface TaskItem {
  id: string;
  type: "script" | "agent" | "detached-agent";
  name: string;
  sessionId: string;
  status: "running" | "done" | "error";
  createdAt: number;
  messageId?: string;
  projectId?: string;
  scriptName?: string;
  command?: string;
  waitingForInput?: boolean;
}
