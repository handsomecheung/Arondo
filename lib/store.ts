import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import crypto from "crypto";
import type { AutoModelEffort } from "./llm/automodel/types";
import { getConfigDir } from "./config";
import { withFileLock, writeJsonAtomic, writeLockedFile } from "./fileLock";

const CONFIG_DIR = getConfigDir();
const SESSIONS_DIR = path.join(CONFIG_DIR, "sessions");
const GEN_SESSIONS_DIR = path.join(CONFIG_DIR, "gen", "sessions");
const ARCHIVED_SESSIONS_DIR = path.join(CONFIG_DIR, "archived", "sessions");
const PROJECTS_DIR = path.join(CONFIG_DIR, "projects");
const ARONDO_CONFIG_FILE = path.join(CONFIG_DIR, "arondo.json");

const DEFAULT_SESSION_ARCHIVE_DAYS = 7;
const SESSION_ARCHIVE_DAYS_DEFAULT =
  Number(process.env.ARONDO_SESSION_ARCHIVE_DAYS_DEFAULT) || DEFAULT_SESSION_ARCHIVE_DAYS;
const DEFAULT_AUTOMATION_SESSION_RETENTION_HOURS = 72;
const parsedAutomationRetentionDefault = Number(process.env.ARONDO_AUTOMATION_SESSION_RETENTION_HOURS_DEFAULT);
const AUTOMATION_SESSION_RETENTION_HOURS_DEFAULT =
  Number.isFinite(parsedAutomationRetentionDefault) && parsedAutomationRetentionDefault > 0
    ? parsedAutomationRetentionDefault
    : DEFAULT_AUTOMATION_SESSION_RETENTION_HOURS;

const FILE_SHOW_HIDDEN_DEFAULT = process.env.ARONDO_FILE_SHOW_HIDDEN_DEFAULT !== "false";

import {
  type AgentModelConfig,
  type AntigravityModelsConfig,
  type AgentModelsConfig,
  DEFAULT_AGENT_MODELS,
  getDefaultAgentModels,
  isAutoAgentExcludable,
  mergeOpencodeModels,
  parseModelLine,
  parseModelList,
} from "./agentModels";

export {
  type AgentModelConfig,
  type AntigravityModelsConfig,
  type AgentModelsConfig,
  DEFAULT_AGENT_MODELS,
  getDefaultAgentModels,
  parseModelLine,
  parseModelList,
};

import type { LlmApiKeySettingKey } from "./llm/config";
import type { AgentFailureKind } from "./agent-failure-classifier";

export interface AppSettings {
  runnerDownloadUrl?: string;
  sessionArchiveDays?: number;
  automationSessionRetentionHours?: number;
  showHiddenFiles?: boolean;
  showAutomationSessions?: boolean;
  enableAutomodel?: boolean;
  llmApiKeys?: Partial<Record<LlmApiKeySettingKey, string>>;
  agentModels?: AgentModelsConfig;
  costModels?: string[];
  costModelsAutoRefresh?: boolean;
  costModelsLastRefreshedAt?: string;
  costModelsLastRefreshError?: string;
}

interface ArondoConfigWithSettings {
  setitngs?: AppSettings;
  [key: string]: unknown;
}

export type SessionStatus = "idle" | "running" | "script-running" | "done" | "needs_attention" | "error";

export type TodoTriggerKind = "manual" | "codebaseReady" | "afterSession" | "quotaAvailable" | "at";

export interface TodoTrigger {
  kind: TodoTriggerKind;
  timestamp?: number; // "at" only
  agentType?: string; // "quotaAvailable" / "quotaRetry" only
  agyQuotaGroup?: "gemini" | "other"; // agy "quotaAvailable" / "quotaRetry" only
  reason?: "quotaRetry"; // "at" only: the heartbeat auto-scheduled this after a quota error
}

export interface Project {
  id: string;
  repoPath: string;
  runnerId: string;
  createdAt: string;
  updatedAt: string;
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
  // Set to true on manual archive, false on manual unarchive. Undefined
  // means never manually touched — the only state auto-archive may act on.
  archivedManually?: boolean;
  // ISO timestamp of when the session was pinned. Pinned sessions are ordered
  // by this value after unread successful completions.
  pinnedAt?: string;
  // ISO timestamp of the last time the user opened this session in the UI.
  // Compared against completedAt to decide whether to show the "unread
  // completion" indicator in the sidebar.
  lastViewedAt?: string;
  // ISO timestamp of the most recent transition to status "done"/"error".
  // Set automatically by updateSession(), never bumped by unrelated patches.
  completedAt?: string;
  // Ids of this session's messages currently todoStatus:"pending". Pure
  // cache/index — the message itself is the source of truth. Maintained by
  // addTodoMessage()/resolveTodoMessage()/changeTodoTrigger().
  pendingTodoMessageIds?: string[];
  // Denormalized kind of the (first) pending todo, so the sidebar/composer
  // can label Draft/Pending without reading messages.json.
  pendingTodoTrigger?: TodoTriggerKind;
  // Most recent concrete agent/model selected when agentType is "auto".
  autoLockedAgentType?: string;
  autoLockedAgentModel?: string;
  autoLockedAgentEffort?: string;
  autoLockedAgyQuotaGroup?: "gemini" | "other";
  model?: string;
  // Prefer OpenCode's free models in Auto Mode, falling back to normal selection
  // when OpenCode is unavailable or has no eligible free models.
  freeModelsFirst?: boolean;
  // Prefer the lowest-cost eligible model from the configured cost-ordered list.
  costFirst?: boolean;
  tokenUuid?: string;
  // Set to true if the session only allows a single message (automation).
  once?: boolean;
  cache?: "on" | "off";
  // Cache key used for the session's cached result. Clients that fingerprint
  // attachments supply it; otherwise it is derived from the prompt.
  cacheKey?: string;
  // Set when the session was created without a Project.
  noProject?: boolean;
  automation?: boolean;
  // Native Jev answers retained for machine consumers of decision sessions.
  decisionAnswers?: Record<string, unknown>;
}

export type MessageType =
  | "chat-user"
  | "chat-system-defined"
  | "agent-run"
  | "agent-return"
  | "script-run"
  | "script-return"
  | "system-info"
  | "system-error"
  | "user-todo"
  | "detached-agent-run"
  | "detached-agent-return";

export type DetachedAgentKind = "review" | "btw";

export type TodoStatus = "pending" | "triggered" | "done" | "failed" | "cancelled" | "expired";

export interface MessageFile {
  name: string;
  serverFilename?: string;
  size?: number;
  mimeType?: string;
}

export interface Message {
  id: string;
  sessionId: string;
  role: "user" | "agent" | "system";
  content: string;
  type?: MessageType;
  parentId?: string;
  createdAt: string;
  pid?: number;
  runnerId?: string;
  exitCode?: number;
  rawExitCode?: number;
  statusOverride?: boolean;
  failureKind?: AgentFailureKind;
  overrideReason?: string;
  runnerLost?: boolean;
  command?: string;
  projectId?: string;
  stoppedByUser?: boolean;
  taskId?: string;
  taskDeleted?: boolean;
  deleted?: boolean;
  resolvedAgentType?: string;
  resolvedModel?: string;
  resolvedEffort?: AutoModelEffort;
  resolvedAgyQuotaGroup?: "gemini" | "other";
  usedFreeModelsFirst?: boolean;
  usedCostFirst?: boolean;
  costFirstTriedModels?: string[];
  prompt?: string;
  tokenUuid?: string;
  userName?: string;
  userColor?: string;
  cache?: "on" | "off";
  waitingForInput?: boolean;
  files?: MessageFile[];
  // Detached agent runs use a fresh agent conversation and never participate
  // in the parent session's normal conversation history.
  detachedKind?: DetachedAgentKind;
  agentSessionKey?: string;
  // "user-todo" messages only:
  todoStatus?: TodoStatus;
  todoTrigger?: TodoTrigger;
  todoResultMessageId?: string;
  todoError?: string;
}

// ─── Once Cache ───────────────────────────────────────────────────────────────

const ONCE_CACHE_DIR = path.join(CONFIG_DIR, "cache", "once");
const ONCE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ONCE_CACHE_KEY_PATTERN = /^[a-f0-9]{64}$/;

interface OnceCacheMetadata {
  createdAt: number;
}

/**
 * Cache keys are sha256 hex digests. They are usually derived from the prompt,
 * but clients that attach files may supply their own key so the file contents
 * participate in the key instead of the volatile runner-side upload paths.
 */
export function isOnceCacheKey(value: unknown): value is string {
  return typeof value === "string" && ONCE_CACHE_KEY_PATTERN.test(value);
}

export function getPromptHash(prompt: string): string {
  return crypto.createHash("sha256").update(prompt.trim()).digest("hex");
}

export function getOnceCacheFilePath(key: string): string {
  if (!isOnceCacheKey(key)) {
    throw new Error(`invalid once cache key: ${key}`);
  }
  return path.join(ONCE_CACHE_DIR, key);
}

export function getOnceCacheMetadataFilePath(key: string): string {
  return `${getOnceCacheFilePath(key)}.meta.json`;
}

export async function readOnceCache(key: string): Promise<string | null> {
  try {
    const filePath = getOnceCacheFilePath(key);
    const metadataPath = getOnceCacheMetadataFilePath(key);
    const metadata = JSON.parse(await fs.readFile(metadataPath, "utf-8")) as OnceCacheMetadata;
    const age = Date.now() - metadata.createdAt;
    if (!Number.isFinite(metadata.createdAt) || age < 0 || age >= ONCE_CACHE_TTL_MS) {
      return null;
    }
    return await fs.readFile(filePath, "utf-8");
  } catch {
    return null;
  }
}

export async function writeOnceCache(key: string, output: string): Promise<void> {
  const filePath = getOnceCacheFilePath(key);
  await writeLockedFile(filePath, output);
  await writeLockedFile(
    getOnceCacheMetadataFilePath(key),
    JSON.stringify({ createdAt: Date.now() } satisfies OnceCacheMetadata, null, 2),
  );
}

export async function deleteOnceCache(key: string): Promise<void> {
  const filePath = getOnceCacheFilePath(key);
  const metadataPath = getOnceCacheMetadataFilePath(key);
  await Promise.all([
    fs.rm(filePath, { force: true }),
    fs.rm(metadataPath, { force: true }),
  ]);
}

import {
  isGenSubSessionId,
  findGenSubSessionDir,
  registerGenSubSession,
  deleteGenSubSessionCache,
  readGenSubSessions,
} from "./gen/sub-sessions";

export { isGenSubSessionId, registerGenSubSession };

export function getSessionDir(id: string, tokenUuid?: string | null): string {
  if (isGenSubSessionId(id)) {
    return findGenSubSessionDir(id, tokenUuid);
  }
  const activeDir = path.join(SESSIONS_DIR, id);
  if (!fsSync.existsSync(activeDir) && fsSync.existsSync(path.join(ARCHIVED_SESSIONS_DIR, id))) {
    return path.join(ARCHIVED_SESSIONS_DIR, id);
  }
  return activeDir;
}

export function isSessionArchived(id: string): boolean {
  return fsSync.existsSync(path.join(ARCHIVED_SESSIONS_DIR, id));
}

function getSessionFilePath(id: string, tokenUuid?: string | null): string {
  return path.join(getSessionDir(id, tokenUuid), "session.json");
}

function getMessagesFilePath(id: string, projectId?: string): string {
  if (!id && projectId) {
    return path.join(getProjectDir(projectId), "messages.json");
  }
  return path.join(getSessionDir(id), "messages.json");
}

export function getProjectDir(id: string): string {
  return path.join(PROJECTS_DIR, id);
}

function getProjectFilePath(id: string): string {
  return path.join(getProjectDir(id), "project.json");
}

async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

async function readJson<T>(filePath: string, defaultValue: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return JSON.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error(`[readJson error] path=${filePath}:`, err);
    }
    return defaultValue;
  }
}

async function writeJson<T>(filePath: string, data: T): Promise<void> {
  await ensureDir(path.dirname(filePath));
  await writeJsonAtomic(filePath, data);
}

// ─── Sessions ─────────────────────────────────────────────────────────────────

export async function getSessions(): Promise<Session[]> {
  try {
    await ensureDir(SESSIONS_DIR);
    const entries = await fs.readdir(SESSIONS_DIR, { withFileTypes: true });
    const sessions: Session[] = [];
    
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const filePath = getSessionFilePath(entry.name);
        try {
          const session = await readJson<Session | null>(filePath, null);
          if (session) {
            sessions.push(await withDerivedSessionError(session));
          }
        } catch {
          // Ignore corrupt metadata
        }
      }
    }
    
    return sessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch {
    return [];
  }
}

export async function getSession(id: string): Promise<Session | undefined> {
  const filePath = getSessionFilePath(id);
  const session = await readJson<Session | null>(filePath, null);
  return session ? withDerivedSessionError(session) : undefined;
}

export async function getGenSubSessions(clientId?: string | null): Promise<Session[]> {
  return readGenSubSessions(readJson, withDerivedSessionError, clientId);
}

export async function getArchivedSessions(): Promise<Session[]> {
  try {
    await ensureDir(ARCHIVED_SESSIONS_DIR);
    const entries = await fs.readdir(ARCHIVED_SESSIONS_DIR, { withFileTypes: true });
    const sessions: Session[] = [];

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const filePath = path.join(ARCHIVED_SESSIONS_DIR, entry.name, "session.json");
        try {
          const session = await readJson<Session | null>(filePath, null);
          if (session) {
            sessions.push(withoutLegacyRunningScripts(session));
          }
        } catch {
          // Ignore corrupt metadata
        }
      }
    }

    return sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch {
    return [];
  }
}

export async function getArchivedSessionPaths(): Promise<string[]> {
  try {
    await ensureDir(ARCHIVED_SESSIONS_DIR);
    const entries = await fs.readdir(ARCHIVED_SESSIONS_DIR, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(ARCHIVED_SESSIONS_DIR, entry.name, "session.json"));
  } catch {
    return [];
  }
}

// ─── Projects ─────────────────────────────────────────────────────────────────

export async function getOrCreateProject(repoPath: string, runnerId: string): Promise<Project> {
  await ensureDir(PROJECTS_DIR);

  const resolvedRepoPath = path.resolve(repoPath);

  try {
    const entries = await fs.readdir(PROJECTS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const filePath = getProjectFilePath(entry.name);
        try {
          const project = await readJson<Project | null>(filePath, null);
          if (project && path.resolve(project.repoPath) === resolvedRepoPath && project.runnerId === runnerId) {
            return project;
          }
        } catch {
          // Ignore corrupt project config
        }
      }
    }
  } catch {
    // Ignore read errors
  }

  const projectId = crypto.randomUUID();
  const project: Project = {
    id: projectId,
    repoPath: resolvedRepoPath,
    runnerId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await writeJson(getProjectFilePath(projectId), project);
  return project;
}

export async function getProjects(): Promise<Project[]> {
  try {
    await ensureDir(PROJECTS_DIR);
    const entries = await fs.readdir(PROJECTS_DIR, { withFileTypes: true });
    const projects: Project[] = [];
    
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const filePath = getProjectFilePath(entry.name);
        try {
          const project = await readJson<Project | null>(filePath, null);
          if (project) {
            projects.push(project);
          }
        } catch {
          // Ignore corrupt project config
        }
      }
    }
    
    return projects.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch {
    return [];
  }
}

export async function getProject(id: string): Promise<Project | undefined> {
  const filePath = getProjectFilePath(id);
  const project = await readJson<Project | null>(filePath, null);
  return project || undefined;
}

function getScriptHistoryFilePath(projectId: string): string {
  return path.join(getProjectDir(projectId), "script-history.json");
}

export async function getScriptHistory(projectId: string): Promise<Record<string, number>> {
  return readJson<Record<string, number>>(getScriptHistoryFilePath(projectId), {});
}

export async function recordScriptHistory(projectId: string, command: string): Promise<void> {
  const filePath = getScriptHistoryFilePath(projectId);
  await withFileLock(filePath, async () => {
    const history = await readJson<Record<string, number>>(filePath, {});
    history[command] = (history[command] || 0) + 1;
    await writeJson(filePath, history);
  });
}

export async function createSession(
  data: Omit<Session, "id" | "projectId" | "createdAt" | "updatedAt"> & { id?: string },
  opts: { noProject?: boolean; automation?: boolean } = {}
): Promise<Session> {
  const id = data.id || crypto.randomUUID();
  if (isGenSubSessionId(id) && data.tokenUuid) {
    registerGenSubSession(id, data.tokenUuid);
  }
  const filePath = getSessionFilePath(id, data.tokenUuid);
  if (fsSync.existsSync(filePath) || fsSync.existsSync(path.join(ARCHIVED_SESSIONS_DIR, id))) {
    throw new Error(`Session with id ${id} already exists`);
  }
  const project = opts.noProject || opts.automation
    ? undefined
    : await getOrCreateProject(data.repoPath, data.runnerId);
  const sessionData = { ...data } as typeof data & { runningScripts?: string[] };
  delete sessionData.runningScripts;
  const session: Session = {
    ...sessionData,
    id,
    ...(project ? { projectId: project.id } : {}),
    ...(opts.noProject || opts.automation ? { noProject: true } : {}),
    ...(opts.automation ? { automation: true } : {}),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await writeJson(filePath, session);
  return session;
}

export async function updateSession(
  id: string,
  patch: Partial<Omit<Session, "id" | "createdAt">>,
  opts?: { touchUpdatedAt?: boolean }
): Promise<Session | undefined> {
  const filePath = getSessionFilePath(id);
  return withFileLock(filePath, async () => {
    const session = await readJson<Session | null>(filePath, null);
    if (!session) return undefined;

    const persistentPatch = { ...patch } as typeof patch & { runningScripts?: string[] };
    delete persistentPatch.errorMessage;
    delete persistentPatch.runningScripts;
    const persistentSession = { ...session };
    delete persistentSession.errorMessage;
    delete (persistentSession as { runningScripts?: string[] }).runningScripts;
    const touchUpdatedAt = opts?.touchUpdatedAt ?? true;
    const updatedAt = touchUpdatedAt ? new Date().toISOString() : persistentSession.updatedAt;
    const updated: Session = {
      ...persistentSession,
      ...persistentPatch,
      id: persistentSession.id,
      createdAt: persistentSession.createdAt,
      repoPath: persistentSession.repoPath,
      projectId: persistentSession.projectId,
      runnerId: persistentSession.runnerId,
      automation: persistentSession.automation,
      noProject: persistentSession.noProject,
      updatedAt,
    };
    if (persistentPatch.status === "done" || persistentPatch.status === "needs_attention" || persistentPatch.status === "error") {
      updated.completedAt = updated.updatedAt;
    }

    await writeJson(filePath, updated);
    return updated;
  });
}

// Records that the user opened this session in the UI. Deliberately bypasses
// updateSession() so it never bumps updatedAt (which would reorder the
// sidebar's most-recently-active sort merely from viewing a session).
export async function touchSessionViewed(id: string): Promise<Session | undefined> {
  const filePath = getSessionFilePath(id);
  return withFileLock(filePath, async () => {
    const session = await readJson<Session | null>(filePath, null);
    if (!session) return undefined;

    const updated: Session = { ...session, lastViewedAt: new Date().toISOString() };
    await writeJson(filePath, updated);
    return updated;
  });
}

// ─── Messages ─────────────────────────────────────────────────────────────────

export async function getMessages(sessionId: string, projectId?: string): Promise<Message[]> {
  return readJson<Message[]>(getMessagesFilePath(sessionId, projectId), []);
}

export async function addMessage(
  data: Omit<Message, "id" | "createdAt"> & { id?: string }
): Promise<Message> {
  const { sessionId, projectId } = data;
  const filePath = getMessagesFilePath(sessionId, projectId);
  return withFileLock(filePath, async () => {
    const all = await readJson<Message[]>(filePath, []);
    const message: Message = {
      ...data,
      id: data.id ?? crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    all.push(message);
    await writeJson(filePath, all);
    return message;
  });
}

export async function updateMessage(
  sessionId: string,
  messageId: string,
  patch: Partial<Omit<Message, "id" | "createdAt">>,
  projectId?: string
): Promise<Message | undefined> {
  const filePath = getMessagesFilePath(sessionId, projectId);
  return withFileLock(filePath, async () => {
    const all = await readJson<Message[]>(filePath, []);
    const index = all.findIndex((m) => m.id === messageId);
    if (index === -1) return undefined;

    const updated: Message = {
      ...all[index],
      ...patch,
    };
    all[index] = updated;
    await writeJson(filePath, all);
    return updated;
  });
}

export function getRunningScriptRuns(messages: Message[]): Message[] {
  const completedRunIds = new Set(
    messages
      .filter((message) => message.type === "script-return" && !message.deleted && message.parentId)
      .map((message) => message.parentId!),
  );
  return messages.filter(
    (message) =>
      message.type === "script-run" &&
      !message.deleted &&
      !completedRunIds.has(message.id),
  );
}

export async function getRunningSessionScriptRuns(sessionId: string): Promise<Message[]> {
  return getRunningScriptRuns(await getMessages(sessionId));
}

export async function markMessageDeleted(
  sessionId: string,
  messageId: string,
  projectId?: string
): Promise<Message[]> {
  const filePath = getMessagesFilePath(sessionId, projectId);
  return withFileLock(filePath, async () => {
    const all = await readJson<Message[]>(filePath, []);
    const target = all.find((m) => m.id === messageId);
    if (!target) return [];

    const updated: Message[] = [];
    for (const msg of all) {
      if (
        msg.id === messageId ||
        msg.parentId === messageId ||
        (target.parentId && (msg.id === target.parentId || msg.parentId === target.parentId))
      ) {
        msg.deleted = true;
        updated.push(msg);
      }
    }
    await writeJson(filePath, all);
    return updated;
  });
}

export function deriveSessionCompletion(messages: Message[]): Pick<Session, "status" | "errorMessage" | "completedAt"> {
  const isWaitingForInput = messages.some((message) => !message.deleted && message.waitingForInput);
  if (isWaitingForInput) {
    return { status: "needs_attention", errorMessage: undefined };
  }

  const completedResults = messages.filter(
    (message) =>
      !message.deleted &&
      (message.type === "agent-return" ||
        message.type === "script-return" ||
        message.type === "detached-agent-return" ||
        message.type === "system-error"),
  );

  if (completedResults.length === 0) {
    return { status: "idle", errorMessage: undefined, completedAt: undefined };
  }

  const resultsWithInitiationTime = completedResults.map((result) => {
    let initiationTime = new Date(result.createdAt).getTime();
    if (result.parentId) {
      const parent = messages.find((m) => m.id === result.parentId);
      if (parent?.createdAt) {
        initiationTime = new Date(parent.createdAt).getTime();
      }
    }
    return { result, initiationTime };
  });

  resultsWithInitiationTime.sort((a, b) => {
    if (b.initiationTime !== a.initiationTime) {
      return b.initiationTime - a.initiationTime;
    }
    return new Date(b.result.createdAt).getTime() - new Date(a.result.createdAt).getTime();
  });

  const latest = resultsWithInitiationTime[0];
  const isError =
    latest.result.content.startsWith("❌") ||
    latest.result.content.startsWith("⚠️") ||
    (latest.result.exitCode !== undefined && latest.result.exitCode !== 0 && !latest.result.statusOverride);

  if (isError) {
    return {
      status: "needs_attention",
      errorMessage: latest.result.content.replace(/^(?:❌|⚠\uFE0F?)\s*(?:Error:\s*)?/, "").trim(),
      completedAt: latest.result.createdAt,
    };
  }

  return {
    status: "done",
    errorMessage: undefined,
    completedAt: latest.result.createdAt,
  };
}

async function withDerivedSessionError(session: Session): Promise<Session> {
  const messages = await getMessages(session.id);
  const completion = deriveSessionCompletion(messages);
  const status =
    session.status === "script-running" && getRunningScriptRuns(messages).some((m) => m.waitingForInput)
      ? "needs_attention"
      : session.status === "script-running" && getRunningScriptRuns(messages).length === 0
      ? completion.status
      : session.status === "error" || session.status === "needs_attention"
      ? completion.status
      : session.status;
  return { ...withoutLegacyRunningScripts(session), status, errorMessage: completion.errorMessage };
}

function withoutLegacyRunningScripts(session: Session): Session {
  const withoutRunningScripts = { ...session } as Session & {
    runningScripts?: string[];
  };
  delete withoutRunningScripts.runningScripts;
  return withoutRunningScripts;
}

// ─── Logs ─────────────────────────────────────────────────────────────────────

export type LogKind = "agent" | "script";
export type LogStream = "stdout" | "stderr";

const EXECUTION_LOG_SUFFIXES = [
  ".agent.stdout.md",
  ".agent.stderr.md",
  ".script.stdout.md",
  ".script.stderr.md",
];

function getLogFilePath(sessionId: string, messageId: string, kind: LogKind, projectId?: string, stream: LogStream = "stdout", tokenUuid?: string | null): string {
  const filename = `${messageId}.${kind}.${stream}.md`;
  if (!sessionId) {
    if (!projectId) {
      throw new Error("getLogFilePath: projectId is required for project-scoped (sessionless) logs");
    }
    return path.join(getProjectDir(projectId), "logs", filename);
  }
  return path.join(getSessionDir(sessionId, tokenUuid), "logs", filename);
}

function getAutomodelLogFilePath(sessionId: string, messageId: string, tokenUuid?: string | null): string {
  return path.join(getSessionDir(sessionId, tokenUuid), "logs", `${messageId}.automodel.log`);
}

export async function clearSessionLog(sessionId: string, messageId: string, kind: LogKind, projectId?: string): Promise<void> {
  const paths = [
    getLogFilePath(sessionId, messageId, kind, projectId),
    getLogFilePath(sessionId, messageId, kind, projectId, "stderr"),
  ];
  await ensureDir(path.dirname(paths[0]));
  await Promise.all(paths.map((logPath) => fs.writeFile(logPath, "", "utf-8")));
}

export async function appendSessionLog(sessionId: string, messageId: string, kind: LogKind, text: string | Uint8Array, raw = false, projectId?: string, stream: LogStream = "stdout"): Promise<void> {
  const logPath = getLogFilePath(sessionId, messageId, kind, projectId, stream);
  await ensureDir(path.dirname(logPath));
  await fs.appendFile(logPath, raw ? text : `${text}\n`, "utf-8");
}

export async function appendAutoagentLog(sessionId: string, messageId: string, text: string, tokenUuid?: string | null): Promise<void> {
  const logPath = path.join(getSessionDir(sessionId, tokenUuid), "logs", `${messageId}.autoagent.log`);
  await ensureDir(path.dirname(logPath));
  await fs.appendFile(logPath, text.endsWith("\n") ? text : `${text}\n`, "utf-8");
}

export async function appendAutomodelLog(sessionId: string, messageId: string, text: string, tokenUuid?: string | null): Promise<void> {
  const logPath = getAutomodelLogFilePath(sessionId, messageId, tokenUuid);
  await ensureDir(path.dirname(logPath));
  await fs.appendFile(logPath, text.endsWith("\n") ? text : `${text}\n`, "utf-8");
}

export async function getAutomodelLog(sessionId: string, messageId: string): Promise<string> {
  try {
    return await fs.readFile(getAutomodelLogFilePath(sessionId, messageId), "utf-8");
  } catch {
    return "";
  }
}

export async function getSessionLog(sessionId: string, messageId: string, kind: LogKind, projectId?: string, stream: LogStream = "stdout"): Promise<string> {
  try {
    return await fs.readFile(getLogFilePath(sessionId, messageId, kind, projectId, stream), "utf-8");
  } catch {
    return "";
  }
}

export async function sessionExecutionLogsContain(sessionId: string, query: string): Promise<boolean> {
  const logDir = path.join(getSessionDir(sessionId), "logs");
  let entries: fsSync.Dirent[];
  try {
    entries = await fs.readdir(logDir, { withFileTypes: true });
  } catch {
    return false;
  }

  const normalizedQuery = query.toLocaleLowerCase();
  for (const entry of entries) {
    if (!entry.isFile() || !EXECUTION_LOG_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) continue;
    const content = await fs.readFile(path.join(logDir, entry.name), "utf-8");
    if (content.toLocaleLowerCase().includes(normalizedQuery)) return true;
  }
  return false;
}

function getHtmlFilePath(sessionId: string, messageId: string, projectId?: string): string {
  if (!sessionId) {
    if (!projectId) {
      throw new Error("getHtmlFilePath: projectId is required for project-scoped (sessionless) logs");
    }
    return path.join(getProjectDir(projectId), "logs", `${messageId}.agent.stdout.html`);
  }
  return path.join(getSessionDir(sessionId), "logs", `${messageId}.agent.stdout.html`);
}

export async function saveSessionHtml(sessionId: string, messageId: string, html: string, projectId?: string): Promise<void> {
  const htmlPath = getHtmlFilePath(sessionId, messageId, projectId);
  await writeLockedFile(htmlPath, html);
}

export async function getSessionHtml(sessionId: string, messageId: string, projectId?: string): Promise<string> {
  try {
    return await fs.readFile(getHtmlFilePath(sessionId, messageId, projectId), "utf-8");
  } catch {
    return "";
  }
}

function getDiffsFilePath(sessionId: string, messageId: string, projectId?: string): string {
  if (!sessionId) {
    if (!projectId) {
      throw new Error("getDiffsFilePath: projectId is required for project-scoped (sessionless) logs");
    }
    return path.join(getProjectDir(projectId), "logs", `${messageId}_diffs.json`);
  }
  return path.join(getSessionDir(sessionId), "logs", `${messageId}_diffs.json`);
}

export async function saveSessionDiffs(sessionId: string, messageId: string, diffs: Record<string, string>, projectId?: string): Promise<void> {
  const diffsPath = getDiffsFilePath(sessionId, messageId, projectId);
  await writeLockedFile(diffsPath, JSON.stringify(diffs, null, 2));
}

export async function getSessionDiffs(sessionId: string, messageId: string, projectId?: string): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(getDiffsFilePath(sessionId, messageId, projectId), "utf-8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

// ─── Todo Messages ──────────────────────────────────────────────────────────
//
// A "todo" message is a chat message that hasn't been dispatched yet — it
// carries a trigger describing when it should fire. This replaces the old
// global scheduled-tasks.json: draft/pending sessions, quota-exhausted
// auto-retry, and follow-ups queued behind a running agent are all just
// "user-todo" messages with a different `todoTrigger.kind`.
//
// `Session.pendingTodoMessageIds`/`pendingTodoTrigger` are a pure cache/index
// over this — always kept in sync here so callers never touch them directly.

async function syncPendingTodoPointer(sessionId: string): Promise<void> {
  const session = await getSession(sessionId);
  if (!session) return;
  const messages = await getMessages(sessionId);
  const pending = messages.filter((m) => m.type === "user-todo" && m.todoStatus === "pending");
  await updateSession(sessionId, {
    pendingTodoMessageIds: pending.map((m) => m.id),
    pendingTodoTrigger: pending[0]?.todoTrigger?.kind,
  });
}

export async function addTodoMessage(
  sessionId: string,
  data: { content: string; prompt?: string; trigger: TodoTrigger; tokenUuid?: string; files?: MessageFile[] }
): Promise<Message> {
  let userName: string | undefined;
  let userColor: string | undefined;
  if (data.tokenUuid) {
    try {
      const { readTokensConfig } = await import("./auth");
      const authConfig = await readTokensConfig();
      const client = authConfig.clients.find(c => c.uuid === data.tokenUuid);
      if (client) {
        userName = client.name;
        userColor = client.color;
      }
    } catch (err) {
      console.error("Failed to resolve user color/name for todo message:", err);
    }
  }

  const message = await addMessage({
    sessionId,
    role: "user",
    content: data.content,
    prompt: data.prompt,
    type: "user-todo",
    todoStatus: "pending",
    todoTrigger: data.trigger,
    tokenUuid: data.tokenUuid,
    userName,
    userColor,
    files: data.files,
  });
  await syncPendingTodoPointer(sessionId);
  return message;
}

export async function resolveTodoMessage(
  sessionId: string,
  messageId: string,
  patch: { todoStatus: TodoStatus; todoResultMessageId?: string; todoError?: string }
): Promise<Message | undefined> {
  const updated = await updateMessage(sessionId, messageId, patch);
  if (updated) await syncPendingTodoPointer(sessionId);
  return updated;
}

export async function changeTodoTrigger(
  sessionId: string,
  messageId: string,
  trigger: TodoTrigger
): Promise<Message | undefined> {
  const updated = await updateMessage(sessionId, messageId, { todoTrigger: trigger });
  if (updated) await syncPendingTodoPointer(sessionId);
  return updated;
}

export async function getPendingTodoMessages(sessionId: string): Promise<Message[]> {
  const messages = await getMessages(sessionId);
  return messages.filter((m) => m.type === "user-todo" && m.todoStatus === "pending");
}

export async function deleteSession(id: string): Promise<void> {
  try {
    const session = await getSession(id);
    const messages = await getMessages(id);
    const hasCache = session?.cache === "on" || messages.some((m) => m.cache === "on");
    if (hasCache) {
      const cacheKeys = new Set<string>();
      if (isOnceCacheKey(session?.cacheKey)) cacheKeys.add(session.cacheKey);
      for (const m of messages) {
        // Legacy entries were keyed by the prompt hash.
        if (m.role !== "user") continue;
        const prompt = m.prompt || m.content;
        if (prompt) cacheKeys.add(getPromptHash(prompt));
      }
      await Promise.all([...cacheKeys].map((key) => deleteOnceCache(key)));
    }
  } catch {
    // Ignore errors reading session or messages during deletion
  }
  const sessionDir = getSessionDir(id);
  deleteGenSubSessionCache(id);
  await fs.rm(sessionDir, { recursive: true, force: true });
}

export async function archiveSession(id: string, manual = false): Promise<void> {
  const sessionDir = getSessionDir(id);
  await ensureDir(ARCHIVED_SESSIONS_DIR);
  await fs.rename(sessionDir, path.join(ARCHIVED_SESSIONS_DIR, id));
  await updateSession(
    id,
    { pinnedAt: undefined, ...(manual ? { archivedManually: true } : {}) },
    { touchUpdatedAt: false }
  );
}

export async function unarchiveSession(id: string): Promise<void> {
  await ensureDir(SESSIONS_DIR);
  await fs.rename(path.join(ARCHIVED_SESSIONS_DIR, id), path.join(SESSIONS_DIR, id));
  await updateSession(id, { archivedManually: false }, { touchUpdatedAt: false });
}

export async function deleteProject(id: string): Promise<void> {
  const projectDir = getProjectDir(id);
  await fs.rm(projectDir, { recursive: true, force: true });
}

export async function getAppSettings(): Promise<AppSettings> {
  const config = await readJson<ArondoConfigWithSettings>(ARONDO_CONFIG_FILE, {});
  const settings = config.setitngs || {};
  const defaults = getDefaultAgentModels();
  const rawAgentModels = settings.agentModels as any;

  // Handle migration if antigravity was stored in flat format or had an argon group
  let rawAgyGemini = rawAgentModels?.antigravity?.gemini;
  let rawAgyOther = rawAgentModels?.antigravity?.other;
  let rawAgyArgon = rawAgentModels?.antigravity?.argon;
  if (!rawAgyGemini && !rawAgyOther && rawAgentModels?.antigravity) {
    const flatModels: string[] = Array.isArray(rawAgentModels.antigravity.availableModels)
      ? rawAgentModels.antigravity.availableModels
      : [];
    const flatDefault: string = typeof rawAgentModels.antigravity.defaultModel === "string"
      ? rawAgentModels.antigravity.defaultModel
      : "";
    rawAgyGemini = {
      defaultModel: flatDefault || defaults.antigravity.gemini.defaultModel,
      availableModels: flatModels.filter((m) => m.toLowerCase().includes("gemini") || m.toLowerCase().includes("orchestrator") || m.toLowerCase().includes("argon")),
    };
    rawAgyOther = {
      defaultModel: defaults.antigravity.other.defaultModel,
      availableModels: flatModels.filter((m) => !m.toLowerCase().includes("gemini") && !m.toLowerCase().includes("orchestrator") && !m.toLowerCase().includes("argon")),
    };
  } else if (rawAgyArgon && rawAgyGemini) {
    // Automatically merge legacy argon group models into gemini group
    const geminiModels: string[] = Array.isArray(rawAgyGemini.availableModels) ? [...rawAgyGemini.availableModels] : [];
    const existingNames = new Set(geminiModels.map(parseModelLine).filter(Boolean));
    if (Array.isArray(rawAgyArgon.availableModels)) {
      for (const model of rawAgyArgon.availableModels) {
        const name = parseModelLine(model);
        if (name && !existingNames.has(name)) {
          geminiModels.push(model);
          existingNames.add(name);
        }
      }
    }
    rawAgyGemini = {
      ...rawAgyGemini,
      availableModels: geminiModels,
    };
  }

  const mergedAgentModels: AgentModelsConfig = {
    opencode: mergeOpencodeModels(rawAgentModels?.opencode),
    antigravity: {
      gemini: {
        defaultModel: rawAgyGemini?.defaultModel !== undefined
          ? rawAgyGemini.defaultModel
          : defaults.antigravity.gemini.defaultModel,
        availableModels: Array.isArray(rawAgyGemini?.availableModels)
          ? rawAgyGemini.availableModels
          : defaults.antigravity.gemini.availableModels,
      },
      other: {
        defaultModel: rawAgyOther?.defaultModel !== undefined
          ? rawAgyOther.defaultModel
          : defaults.antigravity.other.defaultModel,
        availableModels: Array.isArray(rawAgyOther?.availableModels)
          ? rawAgyOther.availableModels
          : defaults.antigravity.other.availableModels,
      },
    },
    claude: {
      defaultModel: rawAgentModels?.claude?.defaultModel !== undefined
        ? rawAgentModels.claude.defaultModel
        : defaults.claude.defaultModel,
      availableModels: Array.isArray(rawAgentModels?.claude?.availableModels)
        ? rawAgentModels.claude.availableModels
        : defaults.claude.availableModels,
    },
    codex: {
      defaultModel: rawAgentModels?.codex?.defaultModel !== undefined
        ? rawAgentModels.codex.defaultModel
        : defaults.codex.defaultModel,
      availableModels: Array.isArray(rawAgentModels?.codex?.availableModels)
        ? rawAgentModels.codex.availableModels
        : defaults.codex.availableModels,
    },
    pi: {
      defaultModel: rawAgentModels?.pi?.defaultModel !== undefined
        ? rawAgentModels.pi.defaultModel
        : defaults.pi?.defaultModel,
      availableModels: Array.isArray(rawAgentModels?.pi?.availableModels)
        ? rawAgentModels.pi.availableModels
        : defaults.pi?.availableModels,
    },
    autoAgentExcluded: Array.isArray(rawAgentModels?.autoAgentExcluded)
      ? rawAgentModels.autoAgentExcluded.filter(isAutoAgentExcludable)
      : [],
  };
  return {
    ...settings,
    agentModels: mergedAgentModels,
  };
}

export async function getAgentModelsConfig(): Promise<AgentModelsConfig> {
  const settings = await getAppSettings();
  return settings.agentModels || getDefaultAgentModels();
}

export async function updateAppSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  return withFileLock(ARONDO_CONFIG_FILE, async () => {
    const config = await readJson<ArondoConfigWithSettings>(ARONDO_CONFIG_FILE, {});
    const current = config.setitngs || {};
    const updated = { ...current, ...patch };
    await writeJson(ARONDO_CONFIG_FILE, { ...config, setitngs: updated });
    return updated;
  });
}

export async function getSessionArchiveDays(): Promise<number> {
  const settings = await getAppSettings();
  return settings.sessionArchiveDays || SESSION_ARCHIVE_DAYS_DEFAULT;
}

export async function getAutomationSessionRetentionHours(): Promise<number> {
  const settings = await getAppSettings();
  return typeof settings.automationSessionRetentionHours === "number" && settings.automationSessionRetentionHours > 0
    ? settings.automationSessionRetentionHours
    : AUTOMATION_SESSION_RETENTION_HOURS_DEFAULT;
}

export async function getShowHiddenFiles(): Promise<boolean> {
  const settings = await getAppSettings();
  return settings.showHiddenFiles !== undefined ? settings.showHiddenFiles : FILE_SHOW_HIDDEN_DEFAULT;
}

export async function getEnableAutomodel(): Promise<boolean> {
  const settings = await getAppSettings();
  return settings.enableAutomodel !== undefined ? settings.enableAutomodel : false;
}

export async function getSessionArchiveAgeMs(): Promise<number> {
  const days = await getSessionArchiveDays();
  return days * 24 * 60 * 60 * 1000;
}
