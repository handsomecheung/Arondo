import { getShowAutomationSessions } from "./automation";
import type { WebSocket } from "ws";
import { eventBus } from "./event-bus";
import {
  appendSessionLog,
  updateSession,
  addMessage,
  getSession,
  getSessionLog,
  getSessions,
  getProjects,
  updateMessage,
  getMessages,
  getRunningSessionScriptRuns,
  isGenSubSessionId,
  writeOnceCache,
  getPromptHash,
  isOnceCacheKey,
  deriveSessionCompletion,
  getAgentModelsConfig,
} from "./store";
import { getCostQuotaScope, markCostQuotaScopeExhausted } from "./costModels";
import type { ConcreteAgentType } from "./agents";
import {
  getAgySessionId,
  saveAgySessionId,
} from "./agents/antigravity";
import { extractCodexSessionId, saveCodexSessionId } from "./agents/codex";
import {
  extractOpencodeSessionId,
  getOpencodeSessionIdSync,
  saveOpencodeSessionId,
} from "./agents/opencode";
import fs from "fs/promises";
import path from "path";
import { StringDecoder } from "string_decoder";
import { getConfigDir, getInnerRunnerQuotaMethod } from "./config";
import { withFileLock, writeJsonAtomic, updateJsonFile } from "./fileLock";
import {
  getAgentQuotaErrorMessage,
} from "./agent-quota-errors";
import { classifyAgentFailure, type AgentFailureKind } from "./agent-failure-classifier";
import { sendWebPushNotification, type WebPushPayload } from "./web-push-server";
import { shouldSendTaskNotification } from "./task-notifications";
import { getAnyLlmConfig } from "./llm";
import { decideQuotaStep } from "./llm/quota";

const CONFIG_DIR = getConfigDir();
const RUNNERS_DIR = path.join(CONFIG_DIR, "runners");
const TASK_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const NOTIFICATION_PREVIEW_LENGTH = 120;

function notificationPreview(value: string | undefined): string | undefined {
  const normalized = value?.replace(/\s+/g, " ").trim();
  if (!normalized) return undefined;
  return normalized.length > NOTIFICATION_PREVIEW_LENGTH
    ? `${normalized.slice(0, NOTIFICATION_PREVIEW_LENGTH - 1)}…`
    : normalized;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RunnerInfo {
  id: string;
  name: string;
  runnerTokenId: string;
  hostname: string;
  ip: string;
  os: string;
  arch: string;
  version: string;
  capabilities: string[];
  agents: string[];
  quotaAgents: RunnerAgentQuotaRef[];
  connected: boolean;
  lastSeenAt?: number;
  connectedAt?: number;
  allowedUserTokenUuids?: string[];
  syncGlobalRules?: boolean;
}

export interface RunnerAgentQuotaRef {
  Type: string;
  Account: string;
  Plan: string;
}

export interface ScriptValidationItem {
  kind: "path" | "command" | "dir";
  value: string;
}

interface RunnerConnection {
  id: string;
  ws: WebSocket;
  info: RunnerInfo;
}

export interface TaskContext {
  taskId: string;
  runnerId: string;
  sessionId: string;
  messageId: string;
  type: "agent" | "script" | "detached-agent";
  scriptName?: string;
  pid?: number;
  createdAt: number;
  completedAt?: number;
  exitCode?: number;
  stoppedByUser?: boolean;
  command?: string;
  projectId?: string;
  prompt?: string;
  agentType?: string;
  agyQuotaGroup?: "gemini" | "other";
  usedCostFirst?: boolean;
  detachedKind?: "review" | "btw";
  cache?: "on" | "off";
  tokenUuid?: string;
  waitingForInput?: boolean;
  logsMayBeIncomplete?: boolean;
  runnerLost?: boolean;
}

export interface BusyShellInfo {
  taskId: string;
  runnerId: string;
  pid?: number;
  workDir?: string;
  command?: string;
  busySince: number;
  sessionId?: string;
  projectId?: string;
  tokenUuid?: string;
  automation?: boolean;
}

interface PendingRequest {
  runnerId: string;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface MessageEnvelope {
  id: string;
  type: "request" | "response" | "stream" | "event";
  method?: string;
  payload: any;
}

// ─── Manager ──────────────────────────────────────────────────────────────────

class RunnerManager {
  private runners = new Map<string, RunnerConnection>();
  private tasks = new Map<string, TaskContext>();
  private busyShells = new Map<string, BusyShellInfo>();
  private shellMeta = new Map<string, { runnerId: string; sessionId?: string; workDir?: string }>();
  private shellStatusSeq = new Map<string, number>();
  private ptyKeyToTaskId = new Map<string, string>();
  private pending = new Map<string, PendingRequest>();
  private execOutputWrites = new Map<string, Promise<void>>();
  private execOutputDecoders = new Map<string, StringDecoder>();
  private cachedAllowedUserTokenUuids = new Map<string, string[]>();
  private cachedSyncGlobalRules = new Map<string, boolean>();
  private idCounter = 0;

  private nextId(): string {
    return `srv_${++this.idCounter}_${Date.now().toString(36)}`;
  }

  private async shouldSendSessionNotification(sessionId: string): Promise<boolean> {
    if (isGenSubSessionId(sessionId)) return false;
    const session = await getSession(sessionId);
    if (!session) return true;
    if (session.automation) return getShowAutomationSessions();
    return true;
  }

  async sendSessionNotification(
    sessionId: string,
    payload: WebPushPayload,
    targetUserTokenUuid?: string,
  ): Promise<void> {
    if (!(await this.shouldSendSessionNotification(sessionId))) return;
    let userUuid = targetUserTokenUuid;
    if (!userUuid && sessionId) {
      const session = await getSession(sessionId);
      userUuid = session?.tokenUuid;
    }
    await sendWebPushNotification(payload, userUuid);
  }

  // ─── Runner persistence ─────────────────────────────────────────────

  private runnerFilePath(id: string): string {
    return path.join(RUNNERS_DIR, id, "runner.json");
  }

  private async persistRunner(info: RunnerInfo): Promise<void> {
    const filePath = this.runnerFilePath(info.id);
    await withFileLock(filePath, () => writeJsonAtomic(filePath, info));
  }

  async restoreRunners(): Promise<void> {
    let restoredCount = 0;
    try {
      await fs.mkdir(RUNNERS_DIR, { recursive: true });
      const entries = await fs.readdir(RUNNERS_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const filePath = path.join(RUNNERS_DIR, entry.name, "runner.json");
        try {
          const raw = await fs.readFile(filePath, "utf-8");
          const info: RunnerInfo = JSON.parse(raw);

          this.cachedAllowedUserTokenUuids.set(info.id, info.allowedUserTokenUuids || []);
          this.cachedSyncGlobalRules.set(info.id, info.syncGlobalRules !== false);
          restoredCount++;
        } catch {
          // Ignore corrupt runner files
        }
      }
      if (restoredCount > 0) {
        console.log(
          `[runner-manager] restored ${restoredCount} known runner(s) from disk`,
        );
      }
    } catch {
      // Directory doesn't exist yet — fine on first run
    }
  }

  // ─── Task persistence ──────────────────────────────────────────────────

  async restoreTasks(): Promise<void> {
    try {
      const { getSessions, getGenSubSessions, getProjects, getMessages } = await import("./store");
      const [normalSessions, genSubSessions] = await Promise.all([getSessions(), getGenSubSessions()]);
      const sessions = [...normalSessions, ...genSubSessions];
      const projects = await getProjects();
      
      const now = Date.now();
      let restoredCount = 0;

      // 1. Restore tasks from sessions
      for (const s of sessions) {
        const msgs = await getMessages(s.id);
        const runMsgs = msgs.filter((m: any) => {
          if (m.type !== "agent-run" && m.type !== "detached-agent-run" && m.type !== "script-run") return false;
          if (m.taskDeleted || m.deleted) return false;
          const returnMsg = msgs.find((ret: any) => ret.parentId === m.id);
          if (returnMsg) {
            const completedAt = new Date(returnMsg.createdAt).getTime();
            // Only restore completed tasks within the retention window (7 days)
            if (now - completedAt > TASK_RETENTION_MS) {
              return false;
            }
          }
          return true;
        });

        for (const m of runMsgs) {
          const taskId = m.taskId || m.id;
          const runnerId = m.runnerId || s.runnerId || "";
          
          let scriptName: string | undefined;
          if (m.type === "script-run") {
            const match = m.content.match(/Running script:\s*\*\*([^*]+)\*\*/i);
            scriptName = match ? match[1].trim() : undefined;
          }

          const returnMsg = msgs.find((ret: any) => ret.parentId === m.id);
          const completedAt = returnMsg ? new Date(returnMsg.createdAt).getTime() : undefined;

          let command = m.command;
          if (!command && m.content) {
            const cmdMatch = m.content.match(/```bash\n([\s\S]*?)```/);
            if (cmdMatch) {
              command = cmdMatch[1].trim();
            }
          }

          const ctx: TaskContext = {
            taskId,
            runnerId,
            sessionId: s.id,
            messageId: m.id,
            type: m.type === "agent-run" ? "agent" : m.type === "detached-agent-run" ? "detached-agent" : "script",
            scriptName,
            pid: m.pid,
            createdAt: new Date(m.createdAt).getTime(),
            command,
            projectId: s.projectId,
            prompt: m.prompt,
            detachedKind: m.detachedKind,
            completedAt,
            exitCode: m.exitCode,
            stoppedByUser: m.stoppedByUser,
            tokenUuid: m.tokenUuid || s.tokenUuid,
            waitingForInput: m.waitingForInput,
            logsMayBeIncomplete: !completedAt,
          };
          this.tasks.set(taskId, ctx);
          const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
          this.ptyKeyToTaskId.set(ptyKey, taskId);
          restoredCount++;
        }
      }

      // 2. Restore tasks from projects
      for (const p of projects) {
        const msgs = await getMessages("", p.id);
        const runMsgs = msgs.filter((m: any) => {
          if (m.type !== "agent-run" && m.type !== "script-run") return false;
          if (m.taskDeleted || m.deleted) return false;
          const returnMsg = msgs.find((ret: any) => ret.parentId === m.id);
          if (returnMsg) {
            const completedAt = new Date(returnMsg.createdAt).getTime();
            // Only restore completed tasks within the retention window (7 days)
            if (now - completedAt > TASK_RETENTION_MS) {
              return false;
            }
          }
          return true;
        });

        for (const m of runMsgs) {
          const taskId = m.taskId || m.id;
          const runnerId = m.runnerId || p.runnerId || "";
          
          let scriptName: string | undefined;
          if (m.type === "script-run") {
            const match = m.content.match(/Running script:\s*\*\*([^*]+)\*\*/i);
            scriptName = match ? match[1].trim() : undefined;
          }

          const returnMsg = msgs.find((ret: any) => ret.parentId === m.id);
          const completedAt = returnMsg ? new Date(returnMsg.createdAt).getTime() : undefined;

          const ctx: TaskContext = {
            taskId,
            runnerId,
            sessionId: "",
            messageId: m.id,
            type: m.type === "agent-run" ? "agent" : "script",
            scriptName,
            pid: m.pid,
            createdAt: new Date(m.createdAt).getTime(),
            command: m.command,
            projectId: p.id,
            prompt: m.prompt,
            completedAt,
            exitCode: m.exitCode,
            stoppedByUser: m.stoppedByUser,
            tokenUuid: m.tokenUuid,
            waitingForInput: m.waitingForInput,
            logsMayBeIncomplete: !completedAt,
          };
          this.tasks.set(taskId, ctx);
          const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
          this.ptyKeyToTaskId.set(ptyKey, taskId);
          restoredCount++;
        }
      }

      if (restoredCount > 0) {
        console.log(
          `[runner-manager] restored ${restoredCount} active task(s) from session/project messages`,
        );
      }
      this.purgeExpiredTasks();
      await this.reconcileSessions();
    } catch (err) {
      console.error("[runner-manager] failed to restore tasks from messages:", err);
      await this.reconcileSessions();
    }
  }

  private async reconcileSessions(): Promise<void> {
    try {
      const processStartTime = Date.now() - (process.uptime() * 1000);
      const sessions = await getSessions();
      for (const s of sessions) {
        if (s.status === "running" || s.status === "script-running") {
          const updatedAtMs = new Date(s.updatedAt || s.createdAt).getTime();
          // Never reconcile sessions that were created or updated very recently
          // or after this process started — they are active in the current server instance.
          if (Date.now() - updatedAtMs < 30_000 || updatedAtMs >= processStartTime - 5000) {
            continue;
          }

          const messages = await getMessages(s.id);
          const executionRuns = messages.filter(
            (message) =>
              (message.type === "agent-run" ||
                message.type === "detached-agent-run" ||
                message.type === "script-run") &&
              !message.deleted &&
              !message.taskDeleted,
          );
          const unfinishedRuns = executionRuns.filter(
            (run) => !messages.some(
              (message) => message.parentId === run.id && !message.deleted,
            ),
          );

          // A script-return can be persisted just before the session status is
          // updated. Recover its final state instead of reporting an interruption.
          if (executionRuns.length > 0 && unfinishedRuns.length === 0) {
            const completion = deriveSessionCompletion(messages);
            const updated = await updateSession(s.id, completion);
            eventBus.publish({ type: "session_updated", payload: updated });
            continue;
          }

          if (unfinishedRuns.length > 0 && unfinishedRuns.every((run) => run.type === "script-run")) {
            // A script rerun removes its previous return message before the
            // runner reports the replacement process. Wait for task.status
            // instead of treating that intentional transition as an outage.
            continue;
          }

          const hasActiveTask = Array.from(this.tasks.values()).some(
            (t) => t.sessionId === s.id && !t.completedAt,
          );
          if (!hasActiveTask) {
            const errorMessage = "Session execution interrupted (possibly server restarted)";
            console.log(
              `[runner-manager] session ${s.id} is marked as "${s.status}" but has no active tasks. Reconciling to "needs_attention".`,
            );
            await updateSession(s.id, {
              status: "needs_attention",
            });
            const message = await addMessage({
              sessionId: s.id,
              role: "system",
              content: `❌ Error: ${errorMessage}`,
              type: "system-error",
            });
            eventBus.publish({ type: "message_added", payload: message });
          }
        }
      }
    } catch (err) {
      console.error("[runner-manager] failed to reconcile sessions:", err);
    }
  }

  // ─── Connection lifecycle ─────────────────────────────────────────────

  async addRunner(ws: WebSocket, registerPayload: any, ip: string | undefined, runnerTokenId: string): Promise<string | null> {
    const hostname: string = registerPayload.hostname || "";

    // A runner token is already 1:1 with a runner identity (bound on first
    // use), so it doubles as the stable key across reconnects/restarts —
    // reuse its bound id if present, otherwise mint a new one.
    const { readTokensConfig, bindRunnerToken } = await import("./auth");
    const { runners: tokenRecords } = await readTokensConfig();
    const tokenRecord = tokenRecords.find((r) => r.id === runnerTokenId);
    if (!tokenRecord) {
      return null;
    }
    const id = tokenRecord.boundRunnerId || crypto.randomUUID();

    // Locks this token to this runner identity on first use; rejects the
    // connection if the token was already bound to a different runner
    // (blocks a leaked token from being replayed to hijack another runner).
    const bound = await bindRunnerToken(runnerTokenId, id);
    if (!bound) {
      return null;
    }
    const name = bound.name || "unknown";

    let quotaAgents: RunnerAgentQuotaRef[] = [];
    try {
      const saved = JSON.parse(await fs.readFile(this.runnerFilePath(id), "utf-8")) as Pick<RunnerInfo, "quotaAgents">;
      quotaAgents = Array.isArray(saved.quotaAgents) ? saved.quotaAgents : [];
    } catch {
      // A new runner has no quota references until its first quota update.
    }

    const info: RunnerInfo = {
      id,
      name,
      runnerTokenId,
      hostname,
      ip: ip || "",
      os: registerPayload.os || "",
      arch: registerPayload.arch || "",
      version: registerPayload.version || "",
      capabilities: registerPayload.capabilities || [],
      agents: registerPayload.agents || [],
      quotaAgents,
      connected: true,
      lastSeenAt: Date.now(),
      connectedAt: Date.now(),
      allowedUserTokenUuids: this.cachedAllowedUserTokenUuids.get(id) || [],
      syncGlobalRules: this.cachedSyncGlobalRules.get(id) ?? true,
    };
    this.cachedSyncGlobalRules.set(id, info.syncGlobalRules!);
    if (ws.readyState !== 1 /* OPEN */) return null;
    const previous = this.runners.get(id);
    this.runners.set(id, { id, ws, info });
    if (previous && previous.ws !== ws && previous.ws.readyState === 1 /* OPEN */) {
      this.sendFire(id, "runner.shutdown", {
        reason: "Another runner connected with the same token.",
      }, previous.ws);
    }
    this.persistRunner(info).catch(() => {});
    console.log(`[runner-manager] runner registered: ${info.name} (${id})`);

    // Sync global rules to runner upon connection
    this.syncGlobalRulesToRunner(id).catch((err) => {
      console.error(`[runner-manager] Failed to sync global rules on register for runner ${id}:`, err);
    });

    // Re-associate persisted tasks that originally belonged to this runner
    for (const [taskId, ctx] of this.tasks) {
      if (ctx.runnerId === id) {
        console.log(
          `[runner-manager] runner ${id} reconnected, task ${taskId} retained`,
        );
      }
    }

    return id;
  }

  // Closes the live connection for a runner, e.g. when an admin revokes its
  // token. The actual cleanup (removeRunner) runs via the ws "close" handler.
  forceDisconnectRunner(runnerId: string): void {
    const conn = this.runners.get(runnerId);
    if (conn && conn.ws.readyState <= 1 /* CONNECTING or OPEN */) {
      conn.ws.close(4004, "Runner token revoked");
    }
  }

  removeRunner(runnerId: string): void {
    const ctrl = this.runners.get(runnerId);
    if (ctrl) {
      ctrl.info.connected = false;
      ctrl.info.lastSeenAt = Date.now();
      this.persistRunner(ctrl.info).catch(() => {});
      this.runners.delete(runnerId);
      console.log(
        `[runner-manager] runner disconnected: ${ctrl.info.name} (${runnerId})`,
      );

      for (const [reqId, pending] of this.pending) {
        if (pending.runnerId !== runnerId) continue;
        pending.reject(new Error("Runner disconnected"));
        clearTimeout(pending.timer);
        this.pending.delete(reqId);
      }

      // The runner keeps its processes alive across a disconnect, so the task
      // stays open until the runner reports its real state after reconnecting.
      // Output and exit events sent while disconnected are dropped by the runner.
      for (const ctx of this.tasks.values()) {
        if (ctx.runnerId === runnerId && !ctx.completedAt) {
          ctx.logsMayBeIncomplete = true;
          console.log(`[runner-manager] task ${ctx.taskId} is waiting for runner ${runnerId} to reconnect`);
        }
      }
      this.clearBusyShellsForRunner(runnerId);
    }
  }

  async deleteRunner(id: string): Promise<boolean> {
    if (this.runners.has(id)) {
      throw new Error("Cannot delete a connected runner");
    }

    const orphanedTaskIds = Array.from(this.tasks.values())
      .filter((ctx) => ctx.runnerId === id && !ctx.completedAt)
      .map((ctx) => ctx.taskId);
    for (const taskId of orphanedTaskIds) {
      this.onExecExit({ taskId, exitCode: -1, runnerLost: true }).catch((err) => {
        console.error("[runner-manager] failed to finalize task of deleted runner:", err);
      });
    }

    // Unbind the runner token so a future reconnect with the same token is
    // treated as a fresh runner identity instead of reusing the deleted one.
    const { readTokensConfig, writeTokensConfig } = await import("./auth");
    const tokensConfig = await readTokensConfig();
    const boundRecord = tokensConfig.runners.find((r) => r.boundRunnerId === id);
    if (boundRecord) {
      boundRecord.boundRunnerId = null;
      await writeTokensConfig(tokensConfig);
    }

    this.cachedAllowedUserTokenUuids.delete(id);
    this.cachedSyncGlobalRules.delete(id);

    const runnerDir = path.join(RUNNERS_DIR, id);
    try {
      await fs.rm(runnerDir, { recursive: true, force: true });
      console.log(`[runner-manager] runner deleted: ${id}`);
      return true;
    } catch (err) {
      console.error(`[runner-manager] failed to delete runner directory ${runnerDir}:`, err);
      return false;
    }
  }

  isTokenRequired(): boolean {
    return true;
  }

  async isTokenAllowedForRunner(info: RunnerInfo, token: string | null): Promise<boolean> {
    const { getRoleByToken, getUuidByToken } = await import("./auth");
    const role = getRoleByToken(token);
    if (role === "admin") {
      return true;
    }
    const allowed = info.allowedUserTokenUuids || [];
    if (allowed.length === 0) {
      return false;
    }
    if (!token) return false;
    const uuid = getUuidByToken(token);
    if (!uuid) return false;
    return allowed.includes(uuid);
  }

  async isTokenAllowedForRunnerId(runnerId: string, token: string | null): Promise<boolean> {
    try {
      const { getRoleByToken, getUuidByToken } = await import("./auth");
      const role = getRoleByToken(token);
      if (role === "admin") {
        return true;
      }
      const filePath = this.runnerFilePath(runnerId);
      let allowed: string[] = [];
      try {
        const raw = await fs.readFile(filePath, "utf-8");
        const info: RunnerInfo = JSON.parse(raw);
        allowed = info.allowedUserTokenUuids || [];
      } catch {
        allowed = this.cachedAllowedUserTokenUuids.get(runnerId) || [];
      }

      if (allowed.length === 0) {
        return false;
      }
      if (!token) return false;
      const uuid = getUuidByToken(token);
      if (!uuid) return false;
      return allowed.includes(uuid);
    } catch {
      return false;
    }
  }

  async updateRunnerAllowedUserTokenUuids(runnerId: string, allowedUserTokenUuids: string[]): Promise<boolean> {
    this.cachedAllowedUserTokenUuids.set(runnerId, allowedUserTokenUuids);
    
    const conn = this.runners.get(runnerId);
    if (conn) {
      conn.info.allowedUserTokenUuids = allowedUserTokenUuids;
      await this.persistRunner(conn.info);
      return true;
    }
    
    const runners = await this.getAllKnownRunners();
    const info = runners.find((r) => r.id === runnerId);
    if (info) {
      info.allowedUserTokenUuids = allowedUserTokenUuids;
      await this.persistRunner(info);
      return true;
    }
    return false;
  }

  getRunners(): RunnerInfo[] {
    return Array.from(this.runners.values()).map((c) => ({ ...c.info }));
  }

  // Called when an admin renames a runner's bound token in Settings, so the
  // displayed name updates immediately instead of waiting for the runner to
  // reconnect and re-register.
  async updateRunnerName(runnerId: string, name: string): Promise<boolean> {
    const conn = this.runners.get(runnerId);
    if (conn) {
      conn.info.name = name;
      await this.persistRunner(conn.info);
      return true;
    }

    const runners = await this.getAllKnownRunners();
    const info = runners.find((r) => r.id === runnerId);
    if (info) {
      info.name = name;
      await this.persistRunner(info);
      return true;
    }
    return false;
  }

  async updateRunnerSyncGlobalRules(runnerId: string, syncGlobalRules: boolean): Promise<boolean> {
    this.cachedSyncGlobalRules.set(runnerId, syncGlobalRules);

    const conn = this.runners.get(runnerId);
    if (conn) {
      conn.info.syncGlobalRules = syncGlobalRules;
      await this.persistRunner(conn.info);
    } else {
      const runners = await this.getAllKnownRunners();
      const info = runners.find((r) => r.id === runnerId);
      if (!info) return false;
      info.syncGlobalRules = syncGlobalRules;
      await this.persistRunner(info);
    }

    if (syncGlobalRules) {
      this.syncGlobalRulesToRunner(runnerId).catch((err) => {
        console.error(`[runner-manager] Failed to sync global rules to runner ${runnerId} after enabling:`, err);
      });
    } else {
      this.removeGlobalRulesFromRunner(runnerId).catch((err) => {
        console.error(`[runner-manager] Failed to remove global rules from runner ${runnerId} after disabling:`, err);
      });
    }
    return true;
  }

  async syncGlobalRulesToRunner(runnerId: string): Promise<void> {
    if (this.cachedSyncGlobalRules.get(runnerId) === false) {
      return;
    }
    const globalRulesPath = path.join(CONFIG_DIR, "global-rules.md");
    try {
      const content = await fs.readFile(globalRulesPath, "utf-8");
      if (content.trim()) {
        console.log(`[runner-manager] Syncing global rules to runner ${runnerId}...`);
        await this.sendRequest(runnerId, "rules.sync", { content });
      }
    } catch (err: any) {
      if (err.code !== "ENOENT") {
        console.error(`[runner-manager] Failed to sync global rules to runner ${runnerId}:`, err);
      }
    }
  }

  async removeGlobalRulesFromRunner(runnerId: string): Promise<void> {
    try {
      console.log(`[runner-manager] Removing synced global rules from runner ${runnerId}...`);
      await this.sendRequest(runnerId, "rules.remove", {});
    } catch (err) {
      console.error(`[runner-manager] Failed to remove global rules from runner ${runnerId}:`, err);
    }
  }

  async getAllKnownRunners(): Promise<RunnerInfo[]> {
    const allRunners = new Map<string, RunnerInfo>();

    for (const conn of this.runners.values()) {
      allRunners.set(conn.id, { ...conn.info });
    }

    try {
      const entries = await fs.readdir(RUNNERS_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (allRunners.has(entry.name)) continue;
        const filePath = path.join(RUNNERS_DIR, entry.name, "runner.json");
        try {
          const raw = await fs.readFile(filePath, "utf-8");
          const info: RunnerInfo = JSON.parse(raw);
          info.connected = false;
          allRunners.set(info.id, info);
        } catch {
          // Ignore corrupt runner files
        }
      }
    } catch {
      // Directory doesn't exist yet
    }

    return Array.from(allRunners.values());
  }

  getRunner(id: string): RunnerConnection | undefined {
    return this.runners.get(id);
  }

  resolveRunnerId(storedId: string): string | undefined {
    if (this.runners.has(storedId)) return storedId;
    return undefined;
  }

  // ─── Request / Response ───────────────────────────────────────────────

  async sendRequest(
    runnerId: string,
    method: string,
    payload: any,
    timeoutMs = 30_000,
  ): Promise<any> {
    const ctrl = this.runners.get(runnerId);
    if (!ctrl) {
      throw new Error(`Runner ${runnerId} not found or disconnected`);
    }

    if (method === "info.fetch") {
      payload = {
        ...payload,
        method: getInnerRunnerQuotaMethod(),
      };
    }

    const id = this.nextId();
    const msg: MessageEnvelope = { id, type: "request", method, payload };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { runnerId, resolve, reject, timer });
      ctrl.ws.send(JSON.stringify(msg));
    });
  }

  sendFire(runnerId: string, method: string, payload: any, ws = this.runners.get(runnerId)?.ws): void {
    if (!ws) {
      console.warn(
        `[runner-manager] sendFire ${method}: runner ${runnerId} not found`,
      );
      return;
    }

    if (method === "info.fetch") {
      payload = {
        ...payload,
        method: getInnerRunnerQuotaMethod(),
      };
    }

    const id = this.nextId();
    const msg: MessageEnvelope = { id, type: "request", method, payload };
    ws.send(JSON.stringify(msg));
  }

  async shutdownRunner(runnerId: string, reason: string): Promise<void> {
    await this.sendRequest(runnerId, "runner.shutdown", { reason }, 10_000);
  }

  async checkPathExists(runnerId: string, path: string): Promise<boolean> {
    const connectedId = this.resolveRunnerId(runnerId);
    if (!connectedId) {
      throw new Error(`Runner ${runnerId} not found or disconnected`);
    }

    let shouldFallbackToFsList = false;
    try {
      const res = await this.sendRequest(connectedId, "fs.infos", { paths: [path] }, 5_000);
      const info = res?.results?.[path];
      if (info && typeof info.exists === "boolean") {
        return info.exists;
      }
      return false;
    } catch (err: any) {
      if (String(err?.message).toLowerCase().includes("unknown method")) {
        shouldFallbackToFsList = true;
      } else {
        throw err;
      }
    }

    if (shouldFallbackToFsList) {
      try {
        await this.sendRequest(connectedId, "fs.list", { path }, 5_000);
        return true;
      } catch (err: any) {
        if (
          err?.code === "NOT_FOUND" ||
          String(err?.message).includes("failed to read directory") ||
          String(err?.message).includes("no such file")
        ) {
          return false;
        }
        throw err;
      }
    }

    return false;
  }

  async checkPathsExist(runnerId: string, paths: string[]): Promise<Record<string, boolean>> {
    if (paths.length === 0) return {};
    const connectedId = this.resolveRunnerId(runnerId);
    if (!connectedId) {
      throw new Error(`Runner ${runnerId} not found or disconnected`);
    }

    const results: Record<string, boolean> = {};
    let shouldFallbackToFsList = false;
    try {
      const res = await this.sendRequest(connectedId, "fs.infos", { paths }, 5_000);
      if (res?.results) {
        for (const p of paths) {
          if (res.results[p] && typeof res.results[p].exists === "boolean") {
            results[p] = res.results[p].exists;
          }
        }
      }
    } catch (err: any) {
      if (String(err?.message).toLowerCase().includes("unknown method")) {
        shouldFallbackToFsList = true;
      } else {
        throw err;
      }
    }

    if (shouldFallbackToFsList) {
      const remaining = paths.filter((p) => results[p] === undefined);
      if (remaining.length > 0) {
        await Promise.all(
          remaining.map(async (p) => {
            try {
              await this.sendRequest(connectedId, "fs.list", { path: p }, 5_000);
              results[p] = true;
            } catch (err: any) {
              if (
                err?.code === "NOT_FOUND" ||
                String(err?.message).includes("failed to read directory") ||
                String(err?.message).includes("no such file")
              ) {
                results[p] = false;
              } else {
                throw err;
              }
            }
          })
        );
      }
    }

    return results;
  }

  /**
   * Ask a runner to validate script history entries. `path` items must be
   * executable files, `dir` items must be directories, and `command` items
   * must resolve through the runner's shell (including aliases and builtins).
   */
  async validateScriptItems(
    runnerId: string,
    workDir: string,
    items: ScriptValidationItem[],
  ): Promise<boolean[]> {
    if (items.length === 0) return [];
    const connectedId = this.resolveRunnerId(runnerId);
    if (!connectedId) {
      throw new Error(`Runner ${runnerId} not found or disconnected`);
    }

    const res = await this.sendRequest(
      connectedId,
      "exec.validate",
      { workDir, items },
      8_000,
    );
    if (!res?.ok || !Array.isArray(res.results) || res.results.length !== items.length) {
      throw new Error("Runner returned an invalid script validation response");
    }
    return res.results.map((value: unknown) => value === true);
  }

  // ─── Task management ─────────────────────────────────────────────────

  async registerTask(ctx: TaskContext): Promise<void> {
    this.tasks.set(ctx.taskId, ctx);
    const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
    this.ptyKeyToTaskId.set(ptyKey, ctx.taskId);
    console.log(
      `[runner-manager] task registered: ${ctx.taskId} (type=${ctx.type}, total=${this.tasks.size})`,
    );
    if (ctx.messageId) {
      try {
        await updateMessage(
          ctx.sessionId,
          ctx.messageId,
          {
            taskId: ctx.taskId,
            runnerId: ctx.runnerId,
            projectId: ctx.projectId,
            command: ctx.command,
          },
          ctx.projectId,
        );
      } catch (err) {
        console.error(
          `[runner-manager] failed to update message with task metadata:`,
          err,
        );
      }
    }
  }

  getTaskContext(taskId: string): TaskContext | undefined {
    return this.tasks.get(taskId);
  }

  getAllTasks(): TaskContext[] {
    return Array.from(this.tasks.values());
  }

  getBusyShells(): BusyShellInfo[] {
    return Array.from(this.busyShells.values());
  }

  registerShellMeta(
    shellId: string,
    meta: { runnerId: string; sessionId?: string; workDir?: string },
  ): void {
    this.shellMeta.set(shellId, meta);
  }

  getRunnerForShell(shellId: string): string | undefined {
    return this.busyShells.get(shellId)?.runnerId || this.shellMeta.get(shellId)?.runnerId;
  }

  async killShell(taskId: string): Promise<boolean> {
    const runnerId = this.getRunnerForShell(taskId);
    if (!runnerId) return false;
    const resolvedRunnerId = this.resolveRunnerId(runnerId);
    if (!resolvedRunnerId) return false;
    try {
      await this.sendRequest(resolvedRunnerId, "exec.cancel", {
        taskId,
        signal: "SIGTERM",
      });
      return true;
    } catch {
      return false;
    }
  }

  getTaskIdByPtyKey(sessionId: string, messageId: string): string | undefined {
    const taskId = this.ptyKeyToTaskId.get(`${sessionId}:${messageId}`);
    if (!taskId) {
      for (const [id, ctx] of this.tasks) {
        if (ctx.messageId === messageId && !ctx.completedAt) {
          return id;
        }
      }
    }
    return taskId;
  }

  getRunnerForTask(taskId: string): string | undefined {
    return this.tasks.get(taskId)?.runnerId;
  }

  updateTaskPid(taskId: string, pid: number): void {
    const ctx = this.tasks.get(taskId);
    if (ctx) {
      ctx.pid = pid;
      console.log(`[runner-manager] task ${taskId} pid=${pid}`);
      if (ctx.messageId) {
        updateMessage(ctx.sessionId, ctx.messageId, { pid }, ctx.projectId).catch((err) => {
          console.error(`[runner-manager] failed to update message with pid:`, err);
        });
      }
    }
  }

  async killTask(sessionId: string, messageId: string): Promise<boolean> {
    let taskId = this.ptyKeyToTaskId.get(`${sessionId}:${messageId}`);
    if (!taskId) {
      for (const [id, ctx] of this.tasks) {
        if (ctx.messageId === messageId && !ctx.completedAt) {
          taskId = id;
          break;
        }
      }
    }
    if (!taskId) return false;

    const ctx = this.tasks.get(taskId);
    if (!ctx) return false;

    const runnerId = this.resolveRunnerId(ctx.runnerId);
    if (!runnerId) return false;

    try {
      ctx.stoppedByUser = true;

      const separator = "\r\n\x1b[90m─── stopped by user ───\x1b[0m\r\n";
      await appendSessionLog(ctx.sessionId, ctx.messageId, ctx.type === "script" ? "script" : "agent", separator, true, ctx.projectId, "stdout");
      eventBus.publish({
        type: "terminal_output",
        payload: {
          sessionId: ctx.sessionId,
          messageId: ctx.messageId,
          data: separator,
        },
      });

      await this.sendRequest(runnerId, "exec.cancel", {
        taskId,
        signal: "SIGTERM",
      });

      setTimeout(() => {
        const currentCtx = this.tasks.get(taskId);
        if (currentCtx && !currentCtx.completedAt) {
          const currentRunnerId = this.resolveRunnerId(currentCtx.runnerId);
          if (currentRunnerId) {
            this.sendRequest(currentRunnerId, "exec.cancel", {
              taskId,
              signal: "SIGKILL",
            }).catch(() => {});
          }
        }
      }, 2500);

      return true;
    } catch (err) {
      console.error(`[runner-manager] failed to kill task ${taskId}:`, err);
      ctx.stoppedByUser = false;
      return false;
    }
  }

  async restartTask(
    sessionId: string,
    messageId: string,
    command: string,
    workDir: string,
    cols = 120,
    rows = 30,
  ): Promise<boolean> {
    const taskId = this.ptyKeyToTaskId.get(`${sessionId}:${messageId}`);
    if (!taskId) return false;

    const ctx = this.tasks.get(taskId);
    if (!ctx) return false;

    const runnerId = this.resolveRunnerId(ctx.runnerId);
    if (!runnerId) return false;

    const previousCompletion = {
      completedAt: ctx.completedAt,
      exitCode: ctx.exitCode,
      stoppedByUser: ctx.stoppedByUser,
    };

    try {
      ctx.completedAt = undefined;
      ctx.exitCode = undefined;
      ctx.stoppedByUser = false;
      const res: any = await this.sendRequest(
        runnerId,
        "exec.restart",
        {
          taskId,
          command,
          workDir,
          cols,
          rows,
        },
        15_000,
      );
      if (res?.pid) this.updateTaskPid(taskId, res.pid);
      return true;
    } catch (err) {
      Object.assign(ctx, previousCompletion);
      console.error(`[runner-manager] failed to restart task ${taskId}:`, err);
      return false;
    }
  }

  removeTasksForSession(sessionId: string): void {
    const toDelete: string[] = [];
    for (const [taskId, ctx] of this.tasks) {
      if (ctx.sessionId === sessionId) {
        const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
        this.ptyKeyToTaskId.delete(ptyKey);
        toDelete.push(taskId);
      }
    }
    for (const taskId of toDelete) {
      this.tasks.delete(taskId);
    }
    if (toDelete.length > 0) {
      console.log(
        `[runner-manager] removed ${toDelete.length} task(s) for deleted session ${sessionId}`,
      );
    }
  }

  removeCompletedTasksForSession(sessionId: string): void {
    const toDelete: string[] = [];
    for (const [taskId, ctx] of this.tasks) {
      if (ctx.sessionId === sessionId && ctx.completedAt) {
        const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
        this.ptyKeyToTaskId.delete(ptyKey);
        toDelete.push(taskId);
      }
    }
    for (const taskId of toDelete) {
      this.tasks.delete(taskId);
    }
    if (toDelete.length > 0) {
      console.log(
        `[runner-manager] removed ${toDelete.length} completed task(s) for archived session ${sessionId}`,
      );
    }
  }

  async deleteTask(taskId: string): Promise<boolean> {
    const ctx = this.tasks.get(taskId);
    if (!ctx || !ctx.completedAt) return false;

    const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
    this.ptyKeyToTaskId.delete(ptyKey);
    this.tasks.delete(taskId);

    try {
      await updateMessage(ctx.sessionId, ctx.messageId, { taskDeleted: true }, ctx.projectId);
    } catch (err) {
      console.error(`[runner-manager] failed to mark task ${taskId} deleted:`, err);
    }
    return true;
  }

  purgeExpiredTasks(): void {
    const now = Date.now();
    const toDelete: string[] = [];
    for (const [taskId, ctx] of this.tasks) {
      if (ctx.completedAt && now - ctx.completedAt > TASK_RETENTION_MS) {
        const ptyKey = `${ctx.sessionId}:${ctx.messageId}`;
        this.ptyKeyToTaskId.delete(ptyKey);
        toDelete.push(taskId);
      }
    }
    for (const taskId of toDelete) {
      this.tasks.delete(taskId);
    }
    if (toDelete.length > 0) {
      console.log(`[runner-manager] purged ${toDelete.length} expired task(s)`);
    }
  }

  // ─── Incoming message handler ─────────────────────────────────────────

  handleMessage(runnerId: string, raw: string): void {
    let msg: MessageEnvelope;
    try {
      msg = JSON.parse(raw);
    } catch {
      console.error(
        "[runner-manager] failed to parse message:",
        raw.slice(0, 200),
      );
      return;
    }

    switch (msg.type) {
      case "request":
        this.handleRunnerRequest(runnerId, msg);
        break;
      case "response":
        this.handleResponse(msg);
        break;
      case "stream":
        this.handleStream(runnerId, msg);
        break;
      case "event":
        this.handleEvent(runnerId, msg);
        break;
      default:
        console.warn(`[runner-manager] unknown message type: ${msg.type}`);
    }
  }

  isLlmAvailable(): boolean {
    return !!getAnyLlmConfig();
  }

  private sendResponse(runnerId: string, reqId: string, payload: any): void {
    const conn = this.runners.get(runnerId);
    if (!conn || conn.ws.readyState !== 1) return;
    conn.ws.send(
      JSON.stringify({
        id: reqId,
        type: "response",
        payload,
      }),
    );
  }

  private async handleRunnerRequest(runnerId: string, msg: MessageEnvelope): Promise<void> {
    switch (msg.method) {
      case "quota.interactiveStep": {
        try {
          const decision = await decideQuotaStep({
            agent: msg.payload?.agent || "",
            step: msg.payload?.step || 0,
            paneText: msg.payload?.paneText || "",
            accountId: msg.payload?.accountId,
          });
          if (!decision) {
            this.sendResponse(runnerId, msg.id, { ok: false, error: { code: "NO_LLM", message: "No LLM available" } });
            return;
          }
          if (decision.status === "quota_extracted" && decision.quota) {
            // Convert decision quota to match Arondo quota payload format
            const q = decision.quota;
            const agent = msg.payload?.agent;
            let formattedQuota: Record<string, unknown> | null = null;
            if (agent === "agy") {
              formattedQuota = {
                Account: q.account || "unknown",
                Plan: q.plan || "unknown",
                DefaultModel: q.defaultModel || "",
                GeminiWeeklyRemain: q.geminiWeeklyRemain ?? null,
                GeminiWeeklyResetsAt: q.geminiWeeklyResetsAt ?? null,
                GeminiHourRemain: q.geminiHourRemain ?? null,
                GeminiHourResetsAt: q.geminiHourResetsAt ?? null,
                OtherWeeklyRemain: q.otherWeeklyRemain ?? null,
                OtherWeeklyResetsAt: q.otherWeeklyResetsAt ?? null,
                OtherHourRemain: q.otherHourRemain ?? null,
                OtherHourResetsAt: q.otherHourResetsAt ?? null,
              };
            } else if (agent === "claude") {
              formattedQuota = {
                Account: q.account || "unknown",
                Plan: q.plan || "unknown",
                DefaultModel: q.defaultModel || "",
                IsAPIKey: q.isApiKey || false,
                HourRemain: q.hourRemain ?? null,
                HourResetAt: q.hourResetsAt ?? null,
                WeekRemain: q.weekRemain ?? null,
                WeekResetsAt: q.weekResetsAt ?? null,
              };
            } else if (agent === "codex") {
              formattedQuota = {
                Account: q.account || "unknown",
                Plan: q.plan || "unknown",
                DefaultModel: q.defaultModel || "",
                FiveHourRemain: q.fiveHourRemain ?? null,
                FiveHourResetAt: q.fiveHourResetsAt ?? null,
                WeeklyRemain: q.weeklyRemain ?? null,
                WeeklyResetAt: q.weeklyResetsAt ?? null,
              };
            }
            if (formattedQuota) {
              await this.onQuotaUpdate(runnerId, { agent, quota: formattedQuota });
            }
          }
          this.sendResponse(runnerId, msg.id, { ok: true, decision });
        } catch (err: any) {
          console.error(`[runner-manager] quota.interactiveStep error:`, err);
          this.sendResponse(runnerId, msg.id, { ok: false, error: { code: "LLM_ERROR", message: err?.message || String(err) } });
        }
        break;
      }
      default:
        this.sendResponse(runnerId, msg.id, { ok: false, error: { code: "NOT_FOUND", message: `unknown method: ${msg.method}` } });
        break;
    }
  }

  private handleResponse(msg: MessageEnvelope): void {
    const pending = this.pending.get(msg.id);
    if (!pending) {
      if (msg.payload?.ok === false) {
        console.warn(
          `[runner-manager] unmatched error response (fire-and-forget): ${msg.payload.error?.message || "unknown"}`,
        );
      }
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(msg.id);

    if (msg.payload?.ok === false) {
      const errMsg = msg.payload.error?.message || "Runner returned error";
      const code = msg.payload.error?.code;
      const err = new Error(code ? `[${code}] ${errMsg}` : errMsg);
      if (code) {
        (err as any).code = code;
      }
      pending.reject(err);
    } else {
      pending.resolve(msg.payload);
    }
  }

  private handleStream(runnerId: string, msg: MessageEnvelope): void {
    if (msg.method === "exec.output") {
      this.onExecOutput(msg.payload).catch((err) => {
        console.error("[runner-manager] onExecOutput error:", err);
      });
    } else if (msg.method === "shell.output") {
      this.onShellOutput(runnerId, msg.payload);
    } else {
      console.warn(`[runner-manager] unknown stream method: ${msg.method}`);
    }
  }

  private handleEvent(runnerId: string, msg: MessageEnvelope): void {
    switch (msg.method) {
      case "exec.exit":
        this.onExecExit(msg.payload).catch((err) => {
          console.error("[runner-manager] onExecExit error:", err);
        });
        break;
      case "exec.inputWait":
        this.onExecInputWait(msg.payload).catch((err) => {
          console.error("[runner-manager] onExecInputWait error:", err);
        });
        break;
      case "shell.exit":
        this.onShellExit(runnerId, msg.payload);
        break;
      case "shell.status":
        this.onShellStatus(runnerId, msg.payload).catch((err) => {
          console.error("[runner-manager] onShellStatus error:", err);
        });
        break;
      case "shell.sync":
        this.onShellSync(runnerId, msg.payload).catch((err) => {
          console.error("[runner-manager] onShellSync error:", err);
        });
        break;
      case "pong":
        break;
      case "task.status":
        this.onTaskStatus(runnerId, msg.payload);
        break;
      case "agent.status":
        this.onAgentStatus(runnerId, msg.payload);
        break;
      case "quota.update":
        this.onQuotaUpdate(runnerId, msg.payload).catch((err) => {
          console.error("[runner-manager] onQuotaUpdate error:", err);
        });
        break;
      default:
        break;
    }
  }

  // ─── Stream/Event handlers ────────────────────────────────────────────

  private onAgentStatus(runnerId: string, payload: { agents: string[] }): void {
    const conn = this.runners.get(runnerId);
    if (!conn || !Array.isArray(payload?.agents)) return;
    conn.info.agents = payload.agents;
    this.persistRunner(conn.info).catch(() => {});
    import("./quota-aggregator").then(({ requestInitialQuotaFetches }) =>
      requestInitialQuotaFetches(),
    );
    console.log(
      `[runner-manager] runner ${runnerId} agents updated: [${payload.agents.join(", ")}]`,
    );
  }

  private async onQuotaUpdate(
    runnerId: string,
    payload: { agent: string; quota: Record<string, unknown> },
  ): Promise<void> {
    const { agent, quota } = payload ?? {};
    if (!agent || !quota) return;
    const agentTypes: Record<string, string> = {
      claude: "claude",
      agy: "antigravity",
      codex: "codex",
      opencode: "opencode",
    };
    const type = agentTypes[agent];
    if (!type) {
      console.warn(`[runner-manager] unknown quota agent: ${agent}`);
      return;
    }
    const rawAccount = quota.Account;
    const plan = quota.Plan;
    if ((rawAccount != null && typeof rawAccount !== "string") || typeof plan !== "string" || !plan) {
      console.warn(`[runner-manager] quota update missing identity for ${agent} on ${runnerId}`);
      return;
    }
    const accountLabel = typeof rawAccount === "string" ? rawAccount.trim() : "";
    const account = !accountLabel || ["unknown", "unauthenticated"].includes(accountLabel.toLowerCase())
      ? runnerId
      : accountLabel;

    const conn = this.runners.get(runnerId);
    if (conn) {
      conn.info.quotaAgents = [
        ...conn.info.quotaAgents.filter((entry) => entry.Type !== type),
        { Type: type, Account: account, Plan: plan },
      ];
      await this.persistRunner(conn.info);
    }

    const quotaPath = path.join(CONFIG_DIR, "autoagent", "agent", "quota.json");
    await updateJsonFile<Record<string, Record<string, unknown>>>(quotaPath, {}, (quotas) => {
      quotas[`${type}_${account}_${plan}`] = {
        ...quota,
        Type: type,
        Account: account,
        Plan: plan,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      return quotas;
    });
    console.log(`[runner-manager] quota saved: ${quotaPath}`);
  }

  private async onExecOutput(payload: {
    taskId: string;
    data: string;
    encoding?: string;
    stream?: "stdout" | "stderr";
  }): Promise<void> {
    const ctx = this.tasks.get(payload.taskId);
    if (!ctx) {
      console.warn(
        `[runner-manager] exec.output for unknown task: ${payload.taskId}`,
      );
      return;
    }

    const stream = payload.stream === "stderr" ? "stderr" : "stdout";
    const data = Buffer.from(
      payload.data,
      payload.encoding === "base64" ? "base64" : "utf-8",
    );
    const previous = this.execOutputWrites.get(payload.taskId) ?? Promise.resolve();
    const writeOutput = async () => {
      await appendSessionLog(ctx.sessionId, ctx.messageId, ctx.type === "script" ? "script" : "agent", data, true, ctx.projectId, stream);

      if (stream === "stdout") {
        const decoderKey = `${payload.taskId}:${stream}`;
        const decoder = this.execOutputDecoders.get(decoderKey) ?? new StringDecoder("utf8");
        this.execOutputDecoders.set(decoderKey, decoder);
        const text = decoder.write(data);
        if (text) {
          eventBus.publish({
            type: "terminal_output",
            payload: {
              sessionId: ctx.sessionId,
              messageId: ctx.messageId,
              data: text,
            },
          });
        }
      }
    };
    const write = previous.then(writeOutput, writeOutput);
    const queued = write.catch((err) => {
      console.error("[runner-manager] onExecOutput error:", err);
    });
    this.execOutputWrites.set(payload.taskId, queued);
    await queued;
  }

  private async drainExecOutput(taskId: string, ctx: TaskContext): Promise<void> {
    const write = this.execOutputWrites.get(taskId);
    if (write) {
      try {
        await write;
      } finally {
        this.execOutputWrites.delete(taskId);
      }
    }

    const decoderKey = `${taskId}:stdout`;
    const decoder = this.execOutputDecoders.get(decoderKey);
    if (!decoder) return;
    this.execOutputDecoders.delete(decoderKey);
    const text = decoder.end();
    if (text) {
      eventBus.publish({
        type: "terminal_output",
        payload: {
          sessionId: ctx.sessionId,
          messageId: ctx.messageId,
          data: text,
        },
      });
    }
  }

  private async onExecExit(payload: {
    taskId: string;
    exitCode: number;
    agyConversationId?: string;
    runnerLost?: boolean;
  }): Promise<void> {
    const ctx = this.tasks.get(payload.taskId);
    if (!ctx) return;
    if (ctx.completedAt) {
      if (ctx.runnerLost && !payload.runnerLost) {
        await this.correctLostAgentTask(ctx, payload.exitCode);
      }
      return;
    }

    ctx.completedAt = Date.now();
    ctx.exitCode = payload.runnerLost ? undefined : payload.exitCode;
    ctx.runnerLost = payload.runnerLost;
    if (ctx.type === "script" && ctx.messageId) {
      ctx.waitingForInput = false;
      const message = await updateMessage(ctx.sessionId, ctx.messageId, { waitingForInput: false }, ctx.projectId);
      if (message) eventBus.publish({ type: "message_updated", payload: message });
    }
    await this.drainExecOutput(payload.taskId, ctx);

    if (payload.agyConversationId) {
      (ctx as any).agyConversationId = payload.agyConversationId;
    }
    
    if (ctx.messageId) {
      try {
        await updateMessage(
          ctx.sessionId,
          ctx.messageId,
          {
            exitCode: ctx.exitCode,
            stoppedByUser: ctx.stoppedByUser,
          },
          ctx.projectId,
        );
      } catch (err) {
        console.error(
          `[runner-manager] failed to update message with exitCode:`,
          err,
        );
      }
    }

    if (ctx.type === "detached-agent") {
      await this.handleDetachedAgentExit(ctx, payload.exitCode);
    } else if (ctx.type === "agent") {
      await this.handleAgentExit(ctx, payload.exitCode);
    } else {
      await this.handleScriptExit(ctx, payload.exitCode);
    }
  }

  private async onExecInputWait(payload: { taskId: string; waiting: boolean }): Promise<void> {
    const ctx = this.tasks.get(payload?.taskId);
    if (!ctx || ctx.type !== "script" || ctx.completedAt || !ctx.messageId) return;

    ctx.waitingForInput = !!payload.waiting;
    const message = await updateMessage(
      ctx.sessionId,
      ctx.messageId,
      { waitingForInput: !!payload.waiting },
      ctx.projectId,
    );
    if (!message) return;
    eventBus.publish({ type: "message_updated", payload: message });

    const hasAgentTask = Array.from(this.tasks.values()).some(
      (t) => t.sessionId === ctx.sessionId && t.type === "agent" && !t.completedAt,
    );
    const nextStatus = payload.waiting ? "needs_attention" : hasAgentTask ? "running" : "script-running";
    const updatedSession = await updateSession(ctx.sessionId, { status: nextStatus });
    eventBus.publish({ type: "session_updated", payload: updatedSession });

    if (!payload.waiting) return;
    if (!shouldSendTaskNotification(ctx.createdAt)) return;
    if (ctx.sessionId && !(await this.shouldSendSessionNotification(ctx.sessionId))) return;
    const session = ctx.sessionId ? await getSession(ctx.sessionId) : undefined;
    const sessionTitle = session?.name || (ctx.sessionId ? ctx.sessionId.slice(0, 8) : undefined);
    const commandPreview = notificationPreview(ctx.command);
    const targetUserTokenUuid = ctx.tokenUuid || session?.tokenUuid;
    sendWebPushNotification({
      title: "⌨️ Script Needs Input",
      body: commandPreview
        ? `${commandPreview}: Waiting for your input.`
        : sessionTitle
          ? `Session "${sessionTitle}": Script is waiting for your input.`
          : "Script is waiting for your input.",
      url: "/",
      tag: `script-input-${ctx.taskId}-${Date.now()}`,
    }, targetUserTokenUuid).catch((err) => {
      console.error("[runner-manager] Failed to send web push for script input:", err);
    });
  }

  private onShellOutput(runnerId: string, payload: {
    taskId: string;
    data: string;
    encoding?: string;
  }): void {
    let data = payload.data;
    if (payload.encoding === "base64") {
      data = Buffer.from(payload.data, "base64").toString("utf-8");
    }
    eventBus.publish({
      type: "shell_output",
      payload: {
        shellId: payload.taskId,
        runnerId,
        data,
      },
    });
  }

  private onShellExit(runnerId: string, payload: {
    taskId: string;
    exitCode: number;
  }): void {
    this.shellMeta.delete(payload.taskId);
    this.shellStatusSeq.set(payload.taskId, (this.shellStatusSeq.get(payload.taskId) ?? 0) + 1);
    const removed = this.busyShells.delete(payload.taskId);
    if (removed) {
      eventBus.publish({
        type: "shell_status",
        payload: {
          taskId: payload.taskId,
          runnerId,
          busy: false,
        },
      });
    }
    eventBus.publish({
      type: "shell_exit",
      payload: {
        shellId: payload.taskId,
        runnerId,
        code: payload.exitCode,
      },
    });
  }

  private clearBusyShellsForRunner(runnerId: string): void {
    for (const [taskId, shell] of this.busyShells) {
      if (shell.runnerId !== runnerId) continue;
      this.shellStatusSeq.set(taskId, (this.shellStatusSeq.get(taskId) ?? 0) + 1);
      this.busyShells.delete(taskId);
      eventBus.publish({
        type: "shell_status",
        payload: {
          taskId,
          runnerId,
          busy: false,
        },
      });
    }
  }

  private async resolveShellScope(
    runnerId: string,
    taskId: string,
    workDir?: string,
  ): Promise<{
    workDir?: string;
    sessionId?: string;
    projectId?: string;
    tokenUuid?: string;
    automation?: boolean;
  }> {
    const meta = this.shellMeta.get(taskId);
    const resolvedWorkDir = workDir || meta?.workDir;
    let sessionId = meta?.sessionId;
    if (!sessionId && taskId.startsWith("shell-")) {
      const candidate = taskId.slice("shell-".length);
      const session = await getSession(candidate);
      if (session) {
        sessionId = session.id;
      }
    }
    if (sessionId) {
      const session = await getSession(sessionId);
      if (session) {
        return {
          workDir: resolvedWorkDir || session.repoPath,
          sessionId: session.id,
          projectId: session.projectId,
          tokenUuid: session.tokenUuid,
          automation: session.automation === true,
        };
      }
    }
    if (resolvedWorkDir) {
      const projects = await getProjects();
      let bestProject: (typeof projects)[number] | undefined;
      for (const project of projects) {
        if (project.runnerId !== runnerId) continue;
        if (
          resolvedWorkDir === project.repoPath ||
          resolvedWorkDir.startsWith(project.repoPath + "/")
        ) {
          if (!bestProject || project.repoPath.length > bestProject.repoPath.length) {
            bestProject = project;
          }
        }
      }
      if (bestProject) {
        return {
          workDir: resolvedWorkDir,
          projectId: bestProject.id,
        };
      }
    }
    return { workDir: resolvedWorkDir };
  }

  private async onShellStatus(
    runnerId: string,
    payload: {
      taskId: string;
      pid?: number;
      workDir?: string;
      busy: boolean;
      command?: string;
      busySince?: number;
    },
  ): Promise<void> {
    if (!payload?.taskId) return;
    const seq = (this.shellStatusSeq.get(payload.taskId) ?? 0) + 1;
    this.shellStatusSeq.set(payload.taskId, seq);

    if (!payload.busy) {
      if (this.busyShells.delete(payload.taskId)) {
        eventBus.publish({
          type: "shell_status",
          payload: {
            taskId: payload.taskId,
            runnerId,
            busy: false,
          },
        });
      }
      return;
    }

    const scope = await this.resolveShellScope(runnerId, payload.taskId, payload.workDir);
    if (this.shellStatusSeq.get(payload.taskId) !== seq || !this.runners.has(runnerId)) {
      return;
    }
    const info: BusyShellInfo = {
      taskId: payload.taskId,
      runnerId,
      pid: payload.pid,
      workDir: scope.workDir,
      command: payload.command,
      busySince: payload.busySince || Date.now(),
      sessionId: scope.sessionId,
      projectId: scope.projectId,
      tokenUuid: scope.tokenUuid,
      automation: scope.automation,
    };
    this.busyShells.set(payload.taskId, info);
    eventBus.publish({
      type: "shell_status",
      payload: { ...info, busy: true },
    });
  }

  private async onShellSync(
    runnerId: string,
    payload: {
      shells: Array<{
        taskId: string;
        pid?: number;
        workDir?: string;
        busy?: boolean;
        command?: string;
        busySince?: number;
      }>;
    },
  ): Promise<void> {
    const incoming = Array.isArray(payload?.shells) ? payload.shells : [];
    const incomingIds = new Set(incoming.map((s) => s.taskId).filter(Boolean));
    for (const [taskId, shell] of this.busyShells) {
      if (shell.runnerId === runnerId && !incomingIds.has(taskId)) {
        this.shellStatusSeq.set(taskId, (this.shellStatusSeq.get(taskId) ?? 0) + 1);
        this.busyShells.delete(taskId);
        eventBus.publish({
          type: "shell_status",
          payload: { taskId, runnerId, busy: false },
        });
      }
    }
    for (const shell of incoming) {
      if (!shell?.taskId) continue;
      await this.onShellStatus(runnerId, { ...shell, busy: true });
    }
  }

  private async correctLostAgentTask(ctx: TaskContext, exitCode: number): Promise<void> {
    if (ctx.type !== "agent") {
      console.warn(`[runner-manager] ignoring late exit for runner lost ${ctx.type} task ${ctx.taskId}`);
      return;
    }
    console.log(`[runner-manager] correcting runner lost task ${ctx.taskId} with exit code ${exitCode}`);
    ctx.runnerLost = false;
    ctx.exitCode = exitCode;
    if (ctx.messageId) {
      await updateMessage(ctx.sessionId, ctx.messageId, { exitCode }, ctx.projectId);
    }
    await this.handleAgentExit(ctx, exitCode, { correction: true });
  }

  private async handleAgentExit(
    ctx: TaskContext,
    exitCode: number,
    options: { correction?: boolean } = {},
  ): Promise<void> {
    if (!ctx.sessionId) {
      return;
    }
    const rawExitCode = ctx.runnerLost ? undefined : exitCode;
    let success = exitCode === 0;

    const session = await getSession(ctx.sessionId);
    const messages = await getMessages(ctx.sessionId);
    const systemMsg = messages.find((m) => m.id === ctx.messageId);
    const resolvedAgentType = systemMsg?.resolvedAgentType || session?.agentType;
    const resolvedModel = systemMsg?.resolvedModel
      || (resolvedAgentType === session?.agentType ? session?.model : undefined);

    if (resolvedAgentType === "antigravity") {
      try {
        const existingAgyId = await getAgySessionId(ctx.sessionId);
        if (!existingAgyId) {
          const convId = (ctx as any).agyConversationId;
          if (convId) {
            await saveAgySessionId(ctx.sessionId, convId);
          }
        }
      } catch (err) {
        console.error(
          "[runner-manager] failed to save agy conversation:",
          err,
        );
      }
    }

    if (resolvedAgentType === "codex") {
      try {
        const log = await getSessionLog(ctx.sessionId, ctx.messageId, "agent", ctx.projectId, "stderr");
        const codexId = extractCodexSessionId(log);
        if (codexId) {
          await saveCodexSessionId(ctx.sessionId, codexId);
        }
      } catch (err) {
        console.error("[runner-manager] failed to save codex session id:", err);
      }
    }

    if (resolvedAgentType === "opencode" && !getOpencodeSessionIdSync(ctx.sessionId) && session?.repoPath) {
      try {
        const res = await this.sendRequest(ctx.runnerId, "opencode.sessionList", {
          workDir: session.repoPath,
        });
        const opencodeId = extractOpencodeSessionId(res?.output ?? "", ctx.sessionId);
        if (opencodeId) {
          await saveOpencodeSessionId(ctx.sessionId, opencodeId);
        }
      } catch (err) {
        console.error("[runner-manager] failed to fetch/save opencode session id:", err);
      }
    }

    let failureKind: AgentFailureKind | undefined;
    let classificationUnavailable: "not_configured" | "request_failed" | undefined;
    let statusOverride = false;
    let overrideReason: string | undefined;

    if (!success && !ctx.stoppedByUser) {
      const [stdoutLog, stderrLog] = await Promise.all([
        getSessionLog(ctx.sessionId, ctx.messageId, "agent", ctx.projectId),
        getSessionLog(ctx.sessionId, ctx.messageId, "agent", ctx.projectId, "stderr"),
      ]);
      const msgIdx = messages.findIndex((m) => m.id === ctx.messageId);
      const lastUserMsg = [...messages.slice(0, msgIdx)].reverse().find((m) => m.role === "user");
      const userPrompt = ctx.prompt || lastUserMsg?.prompt || lastUserMsg?.content;

      const classification = await classifyAgentFailure({
        agentType: resolvedAgentType,
        exitCode,
        exitCodeSynthetic: !!ctx.runnerLost,
        logsMayBeIncomplete: !!ctx.logsMayBeIncomplete,
        command: ctx.command || "",
        userPrompt,
        stdout: stdoutLog,
        stderr: stderrLog,
      });
      if (classification.status === "classified") {
        failureKind = classification.kind;
        if (classification.kind === "completed_with_warnings") {
          success = true;
          statusOverride = true;
          overrideReason = "Process exited with non-zero code, but Jev verified that the agent completed the task and provided a substantive answer in stdout.";
        }
      } else {
        classificationUnavailable = classification.reason;
      }
    } else if (resolvedAgentType === "antigravity") {
      const [stdoutLog, stderrLog] = await Promise.all([
        getSessionLog(ctx.sessionId, ctx.messageId, "agent", ctx.projectId),
        getSessionLog(ctx.sessionId, ctx.messageId, "agent", ctx.projectId, "stderr"),
      ]);
      if (!`${stdoutLog}${stderrLog}`.trim()) failureKind = "unknown";
    }

    if (options.correction) {
      statusOverride = true;
      overrideReason = "The runner reported the agent's real exit after Arondo had marked the task as lost.";
    }

    if (ctx.messageId) {
      try {
        await updateMessage(
          ctx.sessionId,
          ctx.messageId,
          {
            rawExitCode,
            statusOverride,
            failureKind,
            overrideReason,
          },
          ctx.projectId,
        );
      } catch (err) {
        console.error("[runner-manager] failed to update message with exit metadata:", err);
      }
    }

    const quotaExhausted = failureKind === "quota_exhausted";
    if (quotaExhausted && resolvedAgentType && resolvedModel && ctx.type === "agent") {
      const agentModels = await getAgentModelsConfig();
      const scope = getCostQuotaScope(
        resolvedAgentType as ConcreteAgentType,
        resolvedModel,
        agentModels,
      );
      markCostQuotaScopeExhausted(ctx.runnerId, scope);
    }
    const usedCostFirst = Boolean(systemMsg?.usedCostFirst ?? ctx.usedCostFirst);
    if (
      !success &&
      usedCostFirst &&
      !ctx.stoppedByUser &&
      !options.correction &&
      !ctx.runnerLost &&
      ctx.type === "agent"
    ) {
      const { dispatchCostFirstFallback } = await import("./session-actions");
      const retried = await dispatchCostFirstFallback({
        sessionId: ctx.sessionId,
        failedMessageId: ctx.messageId,
        prompt: ctx.prompt,
        rawExitCode,
        statusOverride,
        failureKind,
        overrideReason,
      });
      if (retried) {
        return;
      }
    }

    const invalidModelSelection = failureKind === "invalid_model";
    const emptySuccessfulOutput = success && failureKind === "unknown";

    const stoppedByUser = !!ctx.stoppedByUser;
    const hasRunningScripts = (await getRunningSessionScriptRuns(ctx.sessionId)).length > 0;
    let nextStatus: string;
    if (hasRunningScripts) {
      nextStatus = "script-running";
    } else {
      nextStatus = stoppedByUser || (success && !quotaExhausted && !invalidModelSelection && !emptySuccessfulOutput) ? "done" : "needs_attention";
    }

    const updated = await updateSession(ctx.sessionId, {
      status: nextStatus as any,
      errorMessage: stoppedByUser
        ? undefined
        : invalidModelSelection
        ? "Invalid model selection. Update the model in Admin Settings."
        : quotaExhausted
          ? getAgentQuotaErrorMessage(resolvedAgentType)
          : classificationUnavailable === "not_configured"
            ? "Jev System One is not configured, so Arondo cannot determine why the agent failed or perform follow-up actions. Configure Jev in Admin Settings."
            : classificationUnavailable === "request_failed"
              ? "Jev System One could not determine why the agent failed, so Arondo cannot perform follow-up actions."
              : emptySuccessfulOutput
                ? "The agent exited successfully but produced no output. Arondo cannot determine the cause, so no follow-up action will be performed."
                : failureKind === "completed_with_warnings"
                  ? undefined
                  : ctx.runnerLost && !success
                    ? "The runner lost track of this task before the agent finished. Arondo cannot confirm the agent's exit status."
                  : failureKind === "agent_error"
                    ? "The agent itself failed. Please try again later."
                    : failureKind === "arondo_parameter_error"
                      ? "Arondo may have passed invalid parameters to the agent."
                      : failureKind === "unknown"
                        ? "Arondo could not determine why the agent failed."
          : success
            ? undefined
            : `Agent exited with code ${exitCode}`,
    });

    const shouldCache = (ctx.cache === "on" || session?.cache === "on");
    if (success && shouldCache && !quotaExhausted && !invalidModelSelection && !emptySuccessfulOutput) {
      const msgIdx = messages.findIndex((m) => m.id === ctx.messageId);
      const lastUserMsg = [...messages.slice(0, msgIdx)].reverse().find((m) => m.role === "user");
      const promptToCache = ctx.prompt || lastUserMsg?.prompt || lastUserMsg?.content;
      // A client-supplied key (attachment fingerprint) takes precedence over
      // the prompt hash so reads and writes address the same entry.
      const cacheKey = isOnceCacheKey(session?.cacheKey)
        ? session.cacheKey
        : promptToCache
          ? getPromptHash(promptToCache)
          : undefined;
      if (cacheKey) {
        try {
          const log = await getSessionLog(ctx.sessionId, ctx.messageId, "agent");
          await writeOnceCache(cacheKey, log);
        } catch (err) {
          console.error("[runner-manager] failed to write once cache:", err);
        }
      }
    }

    const content = stoppedByUser
      ? "🛑 Stopped by user"
      : invalidModelSelection
      ? "⚠️ Invalid model selection. Update the model in Admin Settings."
      : quotaExhausted
        ? `⚠️ ${getAgentQuotaErrorMessage(resolvedAgentType)}`
        : classificationUnavailable === "not_configured"
          ? "⚠️ Error: Jev System One is not configured, so Arondo cannot determine the failure cause or perform follow-up actions. Configure Jev in Admin Settings."
          : classificationUnavailable === "request_failed"
            ? "⚠️ Error: Jev System One could not determine the failure cause, so Arondo cannot perform follow-up actions."
            : emptySuccessfulOutput
              ? "⚠️ Agent exited successfully but produced no output. No follow-up action will be performed."
              : ctx.runnerLost && !success
                ? "⚠️ The runner lost track of this task before the agent finished. Arondo cannot confirm the agent's exit status."
              : failureKind === "agent_error"
                ? "⚠️ The agent itself failed. Please try again later."
                : failureKind === "arondo_parameter_error"
                  ? "⚠️ Arondo may have passed invalid parameters to the agent."
                  : failureKind === "unknown"
                    ? "⚠️ Arondo could not determine why the agent failed."
        : success
          ? "✅ Done!"
          : `❌ Error: Agent exited with code ${exitCode}`;
    const returnRole = success && !quotaExhausted && !invalidModelSelection && !emptySuccessfulOutput ? "agent" : "system";
    const previousReturn = options.correction
      ? messages.find((m) => m.parentId === ctx.messageId && m.type === "agent-return")
      : undefined;
    if (previousReturn) {
      const correctedMsg = await updateMessage(ctx.sessionId, previousReturn.id, {
        role: returnRole,
        content,
        cache: shouldCache ? "on" : undefined,
        rawExitCode,
        statusOverride,
        failureKind,
        overrideReason,
        runnerLost: false,
      }, ctx.projectId);
      if (correctedMsg) eventBus.publish({ type: "message_updated", payload: correctedMsg });
    } else {
      const agentMsg = await addMessage({
        sessionId: ctx.sessionId,
        role: returnRole,
        content,
        type: "agent-return",
        parentId: ctx.messageId,
        cache: shouldCache ? "on" : undefined,
        rawExitCode,
        statusOverride,
        failureKind,
        overrideReason,
        runnerLost: ctx.runnerLost ? true : undefined,
      });
      eventBus.publish({ type: "message_added", payload: agentMsg });
    }
    eventBus.publish({ type: "session_updated", payload: (await getSession(ctx.sessionId)) || updated });

    if (
      !stoppedByUser &&
      shouldSendTaskNotification(ctx.createdAt) &&
      await this.shouldSendSessionNotification(ctx.sessionId)
    ) {
      const sessionTitle = session?.name || ctx.sessionId.slice(0, 8);
      const promptPreview = notificationPreview(ctx.prompt);
      const pushTitle = invalidModelSelection
        ? "⚠️ Invalid Model"
        : quotaExhausted
          ? "⚠️ Quota Exhausted"
          : success && !emptySuccessfulOutput
            ? "✅ Task Completed"
            : "❌ Task Failed";
      const pushBody = invalidModelSelection
        ? promptPreview
          ? `${promptPreview}: Invalid model selected.`
          : `Session "${sessionTitle}": Invalid model selected.`
        : quotaExhausted
          ? promptPreview
            ? `${promptPreview}: Quota exhausted for ${resolvedAgentType}.`
            : `Session "${sessionTitle}": Quota exhausted for ${resolvedAgentType}.`
          : success && !emptySuccessfulOutput
            ? promptPreview
              ? `${promptPreview}: Agent finished successfully.`
              : `Session "${sessionTitle}": Agent finished successfully.`
            : ctx.runnerLost
              ? promptPreview
                ? `${promptPreview}: Runner lost track of the task.`
                : `Session "${sessionTitle}": Runner lost track of the task.`
              : promptPreview
                ? `${promptPreview}: Agent exited with error code ${exitCode}.`
                : `Session "${sessionTitle}": Agent exited with error code ${exitCode}.`;

      const targetUserTokenUuid = ctx.tokenUuid || session?.tokenUuid;
      sendWebPushNotification({
        title: pushTitle,
        body: pushBody,
        url: `/`,
        tag: `session-${ctx.sessionId}`,
      }, targetUserTokenUuid).catch((err) => {
        console.error("[runner-manager] Failed to send web push for agent exit:", err);
      });
    }
  }

  private async handleDetachedAgentExit(
    ctx: TaskContext,
    exitCode: number,
  ): Promise<void> {
    const success = exitCode === 0;
    const stoppedByUser = !!ctx.stoppedByUser;
    const content = success
      ? "✅ Done!"
      : stoppedByUser
        ? "🛑 Stopped by user"
        : ctx.runnerLost
          ? "❌ Error: Runner lost track of the agent"
          : `❌ Error: Agent exited with code ${exitCode}`;
    const message = await addMessage({
      sessionId: ctx.sessionId,
      role: success ? "agent" : "system",
      content,
      type: "detached-agent-return",
      parentId: ctx.messageId,
      detachedKind: ctx.detachedKind,
      tokenUuid: ctx.tokenUuid,
    });
    eventBus.publish({ type: "message_added", payload: message });
  }

  private async handleScriptExit(
    ctx: TaskContext,
    exitCode: number,
  ): Promise<void> {
    eventBus.publish({
      type: "terminal_exit",
      payload: {
        sessionId: ctx.sessionId,
        messageId: ctx.messageId,
        code: exitCode,
      },
    });

    const stoppedByUser = !!ctx.stoppedByUser;
    const errorMessage = stoppedByUser
      ? "Stopped by user"
      : ctx.runnerLost
        ? "Runner lost track of the script"
        : `Script exited with code ${exitCode}`;
    const returnMessage = await addMessage({
      sessionId: ctx.sessionId,
      projectId: ctx.projectId,
      role: "system",
      content: exitCode === 0
        ? "✅ Script completed successfully."
        : stoppedByUser
          ? "🛑 Stopped by user"
          : `❌ Error: ${errorMessage}`,
      type: "script-return",
      parentId: ctx.messageId,
      tokenUuid: ctx.tokenUuid,
    });
    eventBus.publish({ type: "message_added", payload: returnMessage });

    if (ctx.sessionId) {
      const hasAgentTask = Array.from(this.tasks.values()).some(
        (t) =>
          t.sessionId === ctx.sessionId && t.type === "agent" && !t.completedAt,
      );
      const runningScripts = await getRunningSessionScriptRuns(ctx.sessionId);

      let nextStatus: string;
      let nextErrorMessage: string | undefined = stoppedByUser ? undefined : errorMessage;
      if (hasAgentTask) {
        nextStatus = "running";
      } else if (runningScripts.length > 0) {
        nextStatus = "script-running";
      } else if (stoppedByUser) {
        nextStatus = "done";
      } else {
        const messages = await getMessages(ctx.sessionId);
        const completion = deriveSessionCompletion(messages);
        nextStatus = completion.status;
        nextErrorMessage = completion.errorMessage;
      }
      const updated = await updateSession(ctx.sessionId, {
        status: nextStatus as any,
        errorMessage: nextStatus === "done" ? undefined : nextErrorMessage,
      });
      eventBus.publish({ type: "session_updated", payload: updated });
    }

    if (
      !stoppedByUser &&
      shouldSendTaskNotification(ctx.createdAt) &&
      (!ctx.sessionId || (await this.shouldSendSessionNotification(ctx.sessionId)))
    ) {
      const session = ctx.sessionId ? await getSession(ctx.sessionId) : undefined;
      const sessionTitle = session?.name || (ctx.sessionId ? ctx.sessionId.slice(0, 8) : undefined);
      const commandPreview = notificationPreview(ctx.command);
      const targetUserTokenUuid = ctx.tokenUuid || session?.tokenUuid;
      sendWebPushNotification({
        title: exitCode === 0 ? "⚡ Script Completed" : "❌ Script Failed",
        body: exitCode === 0
          ? commandPreview
            ? `${commandPreview}: Script finished successfully.`
            : sessionTitle
              ? `Session "${sessionTitle}": Script finished successfully.`
              : "Script finished successfully."
          : commandPreview
            ? `${commandPreview}: ${errorMessage}`
            : sessionTitle
              ? `Session "${sessionTitle}": ${errorMessage}`
              : errorMessage,
        url: `/`,
        tag: ctx.sessionId ? `session-${ctx.sessionId}` : `task-${ctx.taskId}`,
      }, targetUserTokenUuid).catch((err) => {
        console.error("[runner-manager] Failed to send web push for script exit:", err);
      });
    }
  }

  private onTaskStatus(
    runnerId: string,
    payload: {
      tasks: Array<{
        taskId: string;
        state: string;
        exitCode?: number;
      }>;
    },
  ): void {
    if (!payload.tasks) return;

    const reportedTaskIds = new Set(payload.tasks.map((t) => t.taskId));

    for (const t of payload.tasks) {
      if (t.state === "exited" && t.exitCode !== undefined) {
        this.onExecExit({ taskId: t.taskId, exitCode: t.exitCode }).catch(
          (err) => {
            console.error("[runner-manager] onExecExit error:", err);
          },
        );
      } else if (t.state === "running") {
        const ctx = this.tasks.get(t.taskId);
        if (ctx && ctx.runnerId !== runnerId) {
          console.log(
            `[runner-manager] task.status: re-associating ${t.taskId} → ${runnerId}`,
          );
          ctx.runnerId = runnerId;
          if (ctx.messageId) {
            updateMessage(ctx.sessionId, ctx.messageId, { runnerId }, ctx.projectId).catch((err) => {
              console.error(`[runner-manager] failed to update message with re-associated runnerId:`, err);
            });
          }
        }
      }
    }

    // Tasks that belong to this runner but weren't reported (runner restarted
    // and lost track of them) will never produce an exit event
    // Skip already-completed tasks — they are retained for history
    for (const [taskId, ctx] of this.tasks) {
      if (
        ctx.runnerId === runnerId &&
        !ctx.completedAt &&
        !reportedTaskIds.has(taskId)
      ) {
        console.log(
          `[runner-manager] task ${taskId} not reported by runner ${runnerId}, marking as runner lost`,
        );
        this.onExecExit({ taskId, exitCode: -1, runnerLost: true }).catch((err) => {
          console.error("[runner-manager] runner lost task cleanup error:", err);
        });
      }
    }
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

const p = process as typeof process & { __arondoRunnerMgr?: RunnerManager };
if (p.__arondoRunnerMgr) {
  // Hot reload: update prototype so existing singleton gets new/changed methods
  Object.setPrototypeOf(p.__arondoRunnerMgr, RunnerManager.prototype);
} else {
  p.__arondoRunnerMgr = new RunnerManager();
  p.__arondoRunnerMgr.restoreRunners().catch((err) => {
    console.error("[runner-manager] failed to restore runners:", err);
  });
  p.__arondoRunnerMgr.restoreTasks().catch((err) => {
    console.error("[runner-manager] failed to restore tasks:", err);
  });
}

export const runnerManager = p.__arondoRunnerMgr;
