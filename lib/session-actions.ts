import path from "path";
import {
  getSession,
  createSession,
  updateSession,
  addMessage,
  clearSessionLog,
  appendSessionLog,
  appendAutomodelLog,
  appendAutoagentLog,
  isGenSubSessionId,
  registerGenSubSession,
  getMessages,
  getRunningSessionScriptRuns,
  recordScriptHistory,
  getSessionLog,
  readOnceCache,
  getPromptHash,
  isOnceCacheKey,
  getAgentModelsConfig,
  type DetachedAgentKind,
  type MessageFile,
} from "./store";
import { getAgent, resolveAgentType, PROMPT_ENV_VAR, type ConcreteAgentType, type ResolvedAgent } from "./agents";
import { isOpencodeFreeModel } from "./agentModels";
import { getCostQuotaScope, markCostQuotaScopeExhausted } from "./costModels";
import { buildCrossAgentContext } from "./autoagent";
import type { AutoModelEffort } from "./llm/automodel";
import { buildEffortContext } from "./llm/automodel/context";
import { eventBus } from "./event-bus";
import { runnerManager } from "./runner-manager";
import { readTokensConfig } from "./auth";
import { isQuotaErrorMessage } from "./agent-quota-errors";
import { stripAnsi } from "./ansi";
import { shouldSendTaskNotification } from "./task-notifications";
import { executeDecisionSession } from "./decision/runner";

async function launchSessionAgentRun(opts: {
  sessionId: string;
  systemMessageId: string;
  runnerId: string;
  repoPath: string;
  resolved: ResolvedAgent;
  command: string;
  fullPrompt: string;
  taskPrompt: string;
  taskCreatedAt: number;
  cache?: "on" | "off";
  tokenUuid?: string;
  costFirstTriedModels?: string[];
}) {
  const systemMsg = await addMessage({
    id: opts.systemMessageId,
    sessionId: opts.sessionId,
    role: "system",
    content: `⚙️ Executing command:\n\`\`\`bash\n${opts.command}\n\`\`\``,
    type: "agent-run",
    command: opts.command,
    resolvedAgentType: opts.resolved.agentType,
    resolvedModel: opts.resolved.model,
    resolvedEffort: opts.resolved.effort,
    resolvedAgyQuotaGroup: opts.resolved.agyQuotaGroup,
    usedFreeModelsFirst: opts.resolved.usedFreeModelsFirst ? true : undefined,
    usedCostFirst: opts.resolved.usedCostFirst ? true : undefined,
    costFirstTriedModels: opts.costFirstTriedModels,
    prompt: opts.fullPrompt,
    cache: opts.cache,
    tokenUuid: opts.tokenUuid,
  });
  eventBus.publish({ type: "message_added", payload: systemMsg });

  const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
  await runnerManager.registerTask({
    taskId,
    runnerId: opts.runnerId,
    sessionId: opts.sessionId,
    messageId: systemMsg.id,
    type: "agent",
    createdAt: opts.taskCreatedAt,
    agentType: opts.resolved.agentType,
    agyQuotaGroup: opts.resolved.agyQuotaGroup,
    usedFreeModelsFirst: opts.resolved.usedFreeModelsFirst ? true : undefined,
    usedCostFirst: opts.resolved.usedCostFirst ? true : undefined,
    command: opts.command,
    prompt: opts.taskPrompt,
    cache: opts.cache,
    tokenUuid: opts.tokenUuid,
  });

  await clearSessionLog(opts.sessionId, systemMsg.id, "agent");

  runnerManager
    .sendRequest(opts.runnerId, "exec.agent", {
      taskId,
      command: opts.command,
      workDir: opts.repoPath,
      agentType: opts.resolved.agentType,
      prompt: opts.fullPrompt,
      promptEnvVar: PROMPT_ENV_VAR,
    }, 10_000)
    .then((res: any) => {
      if (res?.pid) runnerManager.updateTaskPid(taskId, res.pid);
    })
    .catch(async (err) => {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const updated = await updateSession(opts.sessionId, { status: "needs_attention", errorMessage });
      const errMsg = await addMessage({
        sessionId: opts.sessionId,
        role: "system",
        content: `❌ Failed to start agent: ${errorMessage}`,
        type: "agent-return",
        parentId: systemMsg.id,
      });
      eventBus.publish({ type: "message_added", payload: errMsg });
      eventBus.publish({ type: "session_updated", payload: updated });
    });

  return systemMsg;
}

const MAX_SESSION_NAME_LENGTH = 80;

export type ActionResult = { ok: true; [key: string]: any } | { ok: false; error: string; status: number };

const DETACHED_CONTEXT_MAX_CHARS = 48_000;

export async function buildDetachedAgentContext(sessionId: string): Promise<string> {
  const messages = await getMessages(sessionId);
  const parts: string[] = [];

  for (const message of messages) {
    if (message.deleted) continue;
    if (message.type === "detached-agent-run" || message.type === "detached-agent-return") continue;
    if (message.type === "chat-user") {
      parts.push(`User:\n${message.content}`);
      continue;
    }
    if (message.type === "agent-run") {
      const output = stripAnsi(await getSessionLog(sessionId, message.id, "agent")).trim();
      if (output) parts.push(`Agent (${message.resolvedAgentType || "unknown"}):\n${output}`);
    }
  }

  const context = parts.join("\n\n---\n\n");
  return context.length > DETACHED_CONTEXT_MAX_CHARS
    ? `[Earlier session context omitted to stay within the context limit.]\n\n${context.slice(-DETACHED_CONTEXT_MAX_CHARS)}`
    : context;
}

export async function dispatchDetachedAgent(
  sessionId: string,
  kind: DetachedAgentKind,
  message: string,
  agentType?: string,
): Promise<ActionResult> {
  const session = await getSession(sessionId);
  if (!session) return { ok: false, error: "Session not found", status: 404 };

  const runnerId = runnerManager.resolveRunnerId(session.runnerId);
  if (!runnerId) return { ok: false, error: "No connected runner available", status: 503 };

  const context = await buildDetachedAgentContext(sessionId);
  const trimmedMessage = message.trim();
  const instructions = kind === "review"
    ? "Review the current working tree for correctness, regressions, security issues, and missing tests. Use git diff to inspect changes. Do not modify files. Report findings in severity order with file and line references when possible. If there are no findings, say so clearly."
    : "Answer the user's request using the supplied session context. This is an independent side conversation: do not modify files and do not assume your answer changes the parent session's plan.";
  const prompt = [
    "You are an independent agent. The following is context copied from a parent Arondo session.",
    "Do not continue or alter the parent agent conversation.",
    "<parent-session-context>",
    context || "(The parent session has no normal conversation history yet.)",
    "</parent-session-context>",
    "",
    instructions,
    trimmedMessage ? `\nUser request:\n${trimmedMessage}` : "",
  ].join("\n");

  const runner = runnerManager.getRunner(runnerId);
  if (!session.noProject && session.repoPath && runner) {
    try {
      const exists = await runnerManager.checkPathExists(runnerId, session.repoPath);
      if (!exists) {
        return { ok: false, error: "Session path does not exist on runner", status: 400 };
      }
    } catch (err: any) {
      return { ok: false, error: `Failed to verify session path on runner: ${err?.message || String(err)}`, status: 503 };
    }
  }
  const selectedAgentType = agentType || session.agentType;
  const runMessageId = crypto.randomUUID();
  const resolved = await resolveAgentType(selectedAgentType, runner?.info.agents ?? [], {
    opencodeQuotaRef: runner?.info.quotaAgents?.find((entry) => entry.Type === "opencode") ?? null,
    prompt,
    autoagentLog: (text) => appendAutoagentLog(sessionId, runMessageId, text, session.tokenUuid),
    automodelLog: (text) => appendAutomodelLog(sessionId, runMessageId, text, session.tokenUuid),
    once: session.once,
    model: !agentType || agentType === session.agentType ? session.model : undefined,
    freeModelsFirst: session.freeModelsFirst,
    costFirst: session.costFirst,
    costFirstRunnerId: session.runnerId,
  });

  if (!resolved) return { ok: false, error: "No Auto Mode agent has available quota above 2%", status: 503 };

  const agentSessionKey = crypto.randomUUID();
  const agent = getAgent(resolved.agentType);
  const fullPrompt = agent.buildPrompt(prompt);
  const command = agent.getCommand({
    prompt,
    repoPath: session.repoPath,
    sessionId: agentSessionKey,
    isResume: false,
    model: resolved.model,
    effort: resolved.effort,
  });

  const runMessage = await addMessage({
    id: runMessageId,
    sessionId,
    role: "system",
    content: `⚙️ ${kind === "review" ? "Review" : "By the way"} · Executing command:\n\`\`\`bash\n${command}\n\`\`\``,
    type: "detached-agent-run",
    command,
    resolvedAgentType: resolved.agentType,
    resolvedModel: resolved.model,
    resolvedEffort: resolved.effort,
    prompt: fullPrompt,
    detachedKind: kind,
    agentSessionKey,
  });
  eventBus.publish({ type: "message_added", payload: runMessage });

  const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
  await runnerManager.registerTask({
    taskId,
    runnerId,
    sessionId,
    messageId: runMessage.id,
    type: "detached-agent",
    createdAt: Date.now(),
    agentType: resolved.agentType,
    command,
    prompt: trimmedMessage || instructions,
    detachedKind: kind,
    tokenUuid: session.tokenUuid,
  });
  await clearSessionLog(sessionId, runMessage.id, "agent");

  runnerManager.sendRequest(runnerId, "exec.agent", {
    taskId,
    command,
    workDir: session.repoPath,
    agentType: resolved.agentType,
    prompt: fullPrompt,
    promptEnvVar: PROMPT_ENV_VAR,
  }, 10_000).then((res: any) => {
    if (res?.pid) runnerManager.updateTaskPid(taskId, res.pid);
  }).catch(async (err) => {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorMessageRecord = await addMessage({
      sessionId,
      role: "system",
      content: `❌ Failed to start agent: ${errorMessage}`,
      type: "detached-agent-return",
      parentId: runMessage.id,
      detachedKind: kind,
      tokenUuid: session.tokenUuid,
    });
    eventBus.publish({ type: "message_added", payload: errorMessageRecord });
  });

  return { ok: true, messageId: runMessage.id };
}

/**
 * Starts (or resumes) the agent for a session with a follow-up message.
 * Shared by the /messages API route and the scheduler (afterSession / quotaAvailable triggers).
 */
export async function dispatchFollowupMessage(
  sessionId: string,
  message: string,
  opts: { prompt?: string; type?: string; tokenUuid?: string; files?: MessageFile[] } = {},
): Promise<ActionResult> {
  const taskStartedAt = Date.now();
  const session = await getSession(sessionId);
  if (!session) {
    return { ok: false, error: "Session not found", status: 404 };
  }
  if (session.status === "running") {
    return { ok: false, error: "Agent is already running for this session", status: 400 };
  }
  if (!session.noProject && session.repoPath) {
    const runner = runnerManager.getRunner(session.runnerId);
    if (runner) {
      try {
        const exists = await runnerManager.checkPathExists(session.runnerId, session.repoPath);
        if (!exists) {
          return { ok: false, error: "Session path does not exist on runner", status: 400 };
        }
      } catch (err: any) {
        return { ok: false, error: `Failed to verify session path on runner: ${err?.message || String(err)}`, status: 503 };
      }
    }
  }

  const trimmedMessage = message.trim();
  if (!trimmedMessage) {
    return { ok: false, error: "message is required", status: 400 };
  }
  const trimmedPrompt = opts.prompt?.trim();

  const messages = await getMessages(sessionId);

  // Resolve user name and color from token config
  let userName: string | undefined;
  let userColor: string | undefined;
  if (opts.tokenUuid) {
    try {
      const authConfig = await readTokensConfig();
      const client = authConfig.clients.find(c => c.uuid === opts.tokenUuid);
      if (client) {
        userName = client.name;
        userColor = client.color;
      }
    } catch (err) {
      console.error("Failed to resolve user color/name for message:", err);
    }
  }

  const saveUserMessage = async () => {
    const userMsg = await addMessage({
      sessionId,
      role: "user",
      content: trimmedMessage,
      prompt: trimmedPrompt || undefined,
      type: (opts.type as any) || "chat-user",
      tokenUuid: opts.tokenUuid,
      userName,
      userColor,
      files: opts.files,
    });
    eventBus.publish({ type: "message_added", payload: userMsg });
    return userMsg;
  };

  if (session.agentType === "decision") {
    const userMsg = await saveUserMessage();
    const patch: Record<string, any> = { status: "running" };
    if (!session.name) {
      const firstLine = trimmedMessage.split("\n")[0];
      patch.name = firstLine.length > MAX_SESSION_NAME_LENGTH
        ? firstLine.slice(0, MAX_SESSION_NAME_LENGTH) + "…"
        : firstLine;
    }
    const updatedSession = await updateSession(sessionId, patch);
    eventBus.publish({ type: "session_updated", payload: updatedSession });

    const systemMessageId = crypto.randomUUID();
    const systemMsg = await addMessage({
      id: systemMessageId,
      sessionId,
      role: "system",
      content: "⚙️ Evaluating decision via Jev System One...",
      type: "agent-run",
      resolvedAgentType: "decision",
      prompt: trimmedPrompt || trimmedMessage,
      tokenUuid: opts.tokenUuid || session.tokenUuid,
    });
    eventBus.publish({ type: "message_added", payload: systemMsg });

    executeDecisionSession(updatedSession || session, systemMessageId, trimmedPrompt || trimmedMessage).catch((err) => {
      console.error("[decision] execution error:", err);
    });

    return { ok: true, message: userMsg };
  }

  const runnerConn = runnerManager.getRunner(session.runnerId);

  const lastAgentRun = [...messages].reverse().find((m) => m.type === "agent-run" && m.resolvedAgentType);
  const autoLockedType = session.autoLockedAgentType || lastAgentRun?.resolvedAgentType;
  const autoLockedGroup = session.autoLockedAgyQuotaGroup || lastAgentRun?.resolvedAgyQuotaGroup;
  const autoLockedModel = session.autoLockedAgentModel || lastAgentRun?.resolvedModel;

  const prevQuotaError = session.agentType === "auto" &&
    session.errorMessage != null &&
    isQuotaErrorMessage(session.errorMessage);

  const systemMessageId = crypto.randomUUID();
  const resolved = await resolveAgentType(session.agentType, runnerConn?.info.agents ?? [], {
    opencodeQuotaRef: runnerConn?.info.quotaAgents?.find((entry) => entry.Type === "opencode") ?? null,
    prompt: trimmedPrompt || trimmedMessage,
    autoagentLog: (text) => appendAutoagentLog(sessionId, systemMessageId, text, session.tokenUuid),
    automodelLog: (text) => appendAutomodelLog(sessionId, systemMessageId, text, session.tokenUuid),
    model: session.model,
    freeModelsFirst: session.freeModelsFirst,
    costFirst: session.costFirst,
    costFirstRunnerId: session.runnerId,
    previousRun: lastAgentRun ? {
      agentType: lastAgentRun.resolvedAgentType as ConcreteAgentType,
      model: lastAgentRun.resolvedModel,
      effort: lastAgentRun.resolvedEffort,
    } : undefined,
    context: session.once ? undefined : await buildEffortContext(sessionId, messages),
    lockedAgent: session.agentType === "auto" && autoLockedType &&
      (!prevQuotaError || autoLockedType === "antigravity")
      ? {
        agentType: autoLockedType as ConcreteAgentType,
        model: autoLockedModel,
        effort: session.autoLockedAgentEffort as AutoModelEffort | undefined,
        agyQuotaGroup: autoLockedGroup,
      }
      : undefined,
    once: session.once,
  });
  if (!resolved) return { ok: false, error: "No Auto Mode agent has available quota above 2%", status: 503 };
  const userMsg = await saveUserMessage();
  const resolvedType = resolved.agentType;

  const prevResolvedType = lastAgentRun?.resolvedAgentType;
  const isAgentSwitch = !!prevResolvedType && prevResolvedType !== resolvedType;

  const isResume = isAgentSwitch
    ? messages.some((m) => m.type === "agent-run" && m.resolvedAgentType === resolvedType)
    : messages.some((m) => m.type === "agent-run");

  let effectivePrompt = trimmedPrompt || trimmedMessage;
  if (isAgentSwitch) {
    const ctx = await buildCrossAgentContext(sessionId, resolvedType, messages);
    if (ctx) effectivePrompt = `${ctx}\n\n${effectivePrompt}`;
  }

  const agent = getAgent(resolvedType);
  const fullPrompt = agent.buildPrompt(effectivePrompt);
  const command = agent.getCommand({
    prompt: effectivePrompt,
    repoPath: session.repoPath,
    sessionId,
    isResume,
    model: resolved.model,
    effort: resolved.effort,
  });

  const patch: Record<string, any> = { status: "running" };
  if (!session.name) {
    const firstLine = trimmedMessage.split("\n")[0];
    patch.name = firstLine.length > MAX_SESSION_NAME_LENGTH
      ? firstLine.slice(0, MAX_SESSION_NAME_LENGTH) + "…"
      : firstLine;
  }
  if (session.agentType === "auto") {
    patch.autoLockedAgentType = resolvedType;
    patch.autoLockedAgentModel = resolved.model ?? undefined;
    patch.autoLockedAgentEffort = resolved.effort ?? undefined;
    patch.autoLockedAgyQuotaGroup = resolved.agyQuotaGroup;
    if (prevQuotaError) {
      patch.errorMessage = undefined;
    }
  }
  const updatedSession = await updateSession(sessionId, patch);
  eventBus.publish({ type: "session_updated", payload: updatedSession });

  const runnerId = runnerManager.resolveRunnerId(session.runnerId);
  if (!runnerId) {
    return { ok: false, error: "No connected runner available", status: 503 };
  }

  await launchSessionAgentRun({
    sessionId,
    systemMessageId,
    runnerId,
    repoPath: session.repoPath,
    resolved,
    command,
    fullPrompt,
    taskPrompt: trimmedPrompt || trimmedMessage,
    taskCreatedAt: taskStartedAt,
    tokenUuid: opts.tokenUuid || session.tokenUuid,
  });

  return { ok: true, message: userMsg };
}

function deriveSessionName(prompt: string, repoPath: string): string {
  if (prompt && prompt.trim()) {
    const firstLine = prompt.trim().split("\n")[0];
    return firstLine.length > MAX_SESSION_NAME_LENGTH
      ? firstLine.slice(0, MAX_SESSION_NAME_LENGTH) + "…"
      : firstLine;
  }
  return path.basename(repoPath) || "Untitled";
}

/**
 * Creates a brand-new session and immediately starts the agent.
 * Shared by the /sessions API route (POST, non-blank prompt) and the
 * scheduler (draft's codebaseReady trigger).
 */
export async function dispatchCreateSession(
  runnerId: string,
  repoPath: string,
  agentType: string,
  prompt: string,
  opts: { id?: string; name?: string; tokenUuid?: string; displayMessage?: string; noProject?: boolean; automation?: boolean; once?: boolean; cache?: "on" | "off"; cacheKey?: string; files?: MessageFile[]; model?: string; freeModelsFirst?: boolean; costFirst?: boolean } = {},
): Promise<ActionResult> {
  const taskStartedAt = Date.now();
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt) {
    return { ok: false, error: "prompt is required", status: 400 };
  }
  const displayMessage = opts.displayMessage?.trim() || trimmedPrompt;
  // Cache-on runs are single-use, so the key is resolved once and reused when
  // the output is written back after the agent finishes.
  const cacheKey = opts.cache === "on"
    ? (isOnceCacheKey(opts.cacheKey) ? opts.cacheKey : getPromptHash(trimmedPrompt))
    : undefined;

  if (cacheKey) {
    const cachedOutput = await readOnceCache(cacheKey);
    if (cachedOutput !== null) {
      const session = await createSession({
        id: opts.id,
        status: "done",
        name: opts.name?.trim() || deriveSessionName(displayMessage, repoPath),
        agentType,
        model: opts.model?.trim() || undefined,
        freeModelsFirst: opts.freeModelsFirst ? true : undefined,
        costFirst: opts.costFirst ? true : undefined,
        repoPath,
        runnerId,
        tokenUuid: opts.tokenUuid,
        once: opts.once ? true : undefined,
        cache: "on",
        cacheKey,
      }, { noProject: opts.noProject, automation: opts.automation });

      await updateSession(session.id, { status: "done" });

      const userMessage = await addMessage({
        sessionId: session.id,
        role: "user",
        content: displayMessage,
        prompt: trimmedPrompt,
        type: "chat-user",
        tokenUuid: opts.tokenUuid,
        cache: "on",
        files: opts.files,
      });
      eventBus.publish({ type: "message_added", payload: userMessage });

      const systemMessageId = crypto.randomUUID();
      const systemMsg = await addMessage({
        id: systemMessageId,
        sessionId: session.id,
        role: "system",
        content: `⚙️ Executing command:\n\`\`\`bash\n[cached: ${cacheKey}]\n\`\`\``,
        type: "agent-run",
        command: `[cached: ${cacheKey}]`,
        resolvedAgentType: agentType,
        prompt: trimmedPrompt,
        cache: "on",
      });
      eventBus.publish({ type: "message_added", payload: systemMsg });

      await clearSessionLog(session.id, systemMessageId, "agent");
      await appendSessionLog(session.id, systemMessageId, "agent", cachedOutput, true);

      const agentMsg = await addMessage({
        sessionId: session.id,
        role: "agent",
        content: "✅ Done!",
        type: "agent-return",
        parentId: systemMsg.id,
        cache: "on",
      });
      eventBus.publish({ type: "message_added", payload: agentMsg });

      const updated = (await getSession(session.id)) || session;
      eventBus.publish({ type: "session_updated", payload: updated });
      if (shouldSendTaskNotification(taskStartedAt)) {
        runnerManager.sendSessionNotification(session.id, {
          title: "✅ Task Completed",
          body: `${trimmedPrompt.slice(0, 119)}${trimmedPrompt.length > 119 ? "…" : ""}: Result returned from cache.`,
          url: "/",
          tag: `session-${session.id}`,
        }, opts.tokenUuid || session.tokenUuid).catch((err) => {
          console.error("[session-actions] Failed to send web push for cached agent result:", err);
        });
      }
      return { ok: true, session: updated };
    }
  }

  if (agentType === "decision") {
    const session = await createSession({
      id: opts.id,
      status: "running",
      name: opts.name?.trim() || deriveSessionName(displayMessage, repoPath),
      agentType,
      model: opts.model?.trim() || undefined,
      freeModelsFirst: opts.freeModelsFirst ? true : undefined,
      costFirst: opts.costFirst ? true : undefined,
      repoPath,
      runnerId,
      tokenUuid: opts.tokenUuid,
      once: opts.once ? true : undefined,
      cache: opts.cache === "on" ? "on" : undefined,
      cacheKey,
    }, { noProject: opts.noProject, automation: opts.automation });

    const userMessage = await addMessage({
      sessionId: session.id,
      role: "user",
      content: displayMessage,
      prompt: trimmedPrompt,
      type: "chat-user",
      tokenUuid: opts.tokenUuid,
      cache: opts.cache === "on" ? "on" : undefined,
      files: opts.files,
    });
    eventBus.publish({ type: "message_added", payload: userMessage });

    const systemMessageId = crypto.randomUUID();
    const systemMsg = await addMessage({
      id: systemMessageId,
      sessionId: session.id,
      role: "system",
      content: "⚙️ Evaluating decision via Jev System One...",
      type: "agent-run",
      resolvedAgentType: "decision",
      prompt: trimmedPrompt,
      cache: opts.cache === "on" ? "on" : undefined,
      tokenUuid: opts.tokenUuid || session.tokenUuid,
    });
    eventBus.publish({ type: "message_added", payload: systemMsg });

    executeDecisionSession(session, systemMessageId, trimmedPrompt).catch((err) => {
      console.error("[decision] execution error:", err);
    });

    return { ok: true, session };
  }

  const run = runnerManager.getRunner(runnerId);
  if (!run) {
    return { ok: false, error: "Runner not found or disconnected", status: 503 };
  }

  const sessionId = opts.id || crypto.randomUUID();
  const systemMessageId = crypto.randomUUID();
  if (opts.tokenUuid && isGenSubSessionId(sessionId)) {
    registerGenSubSession(sessionId, opts.tokenUuid);
  }
  const resolved = await resolveAgentType(agentType, run.info.agents, {
    opencodeQuotaRef: run.info.quotaAgents?.find((entry) => entry.Type === "opencode") ?? null,
    prompt: trimmedPrompt,
    autoagentLog: (text) => appendAutoagentLog(sessionId, systemMessageId, text, opts.tokenUuid),
    automodelLog: (text) => appendAutomodelLog(sessionId, systemMessageId, text, opts.tokenUuid),
    once: opts.once,
    model: opts.model,
    freeModelsFirst: opts.freeModelsFirst,
    costFirst: opts.costFirst,
    costFirstRunnerId: runnerId,
  });
  if (!resolved) return { ok: false, error: "No Auto Mode agent has available quota above 2%", status: 503 };
  const resolvedType = resolved.agentType;
  const agent = getAgent(resolvedType);
  const fullPrompt = agent.buildPrompt(trimmedPrompt);
  const command = agent.getCommand({
    prompt: trimmedPrompt,
    repoPath,
    sessionId: sessionId,
    isResume: false,
    model: resolved.model,
    effort: resolved.effort,
  });

  const session = await createSession({
    id: sessionId,
    status: "running",
    name: opts.name?.trim() || deriveSessionName(displayMessage, repoPath),
    agentType,
    model: opts.model?.trim() || undefined,
    freeModelsFirst: opts.freeModelsFirst ? true : undefined,
    costFirst: opts.costFirst ? true : undefined,
    repoPath,
    runnerId,
    tokenUuid: opts.tokenUuid,
    once: opts.once ? true : undefined,
    cache: opts.cache === "on" ? "on" : undefined,
    cacheKey,
    ...(agentType === "auto" ? {
      autoLockedAgentType: resolvedType,
      autoLockedAgentModel: resolved.model ?? undefined,
      autoLockedAgentEffort: resolved.effort ?? undefined,
      autoLockedAgyQuotaGroup: resolved.agyQuotaGroup,
    } : {}),
  }, { noProject: opts.noProject, automation: opts.automation });

  const userMessage = await addMessage({
    sessionId: session.id,
    role: "user",
    content: displayMessage,
    prompt: trimmedPrompt,
    type: "chat-user",
    tokenUuid: opts.tokenUuid,
    cache: opts.cache === "on" ? "on" : undefined,
    files: opts.files,
  });
  eventBus.publish({ type: "message_added", payload: userMessage });

  const systemMsg = await launchSessionAgentRun({
    sessionId: session.id,
    systemMessageId,
    runnerId,
    repoPath,
    resolved,
    command,
    fullPrompt,
    taskPrompt: trimmedPrompt,
    taskCreatedAt: taskStartedAt,
    cache: opts.cache === "on" ? "on" : undefined,
    tokenUuid: opts.tokenUuid || session.tokenUuid,
  });

  return { ok: true, session, messageId: systemMsg.id };
}

/**
 * Automatically retries a failed Free Models First run using the normal agent/model
 * selection strategy when OpenCode's free-model quota is exhausted.
 */
export async function dispatchFreeFirstQuotaFallback(opts: {
  sessionId: string;
  failedMessageId: string;
  prompt?: string;
  rawExitCode?: number;
  statusOverride?: boolean;
  overrideReason?: string;
}): Promise<boolean> {
  const session = await getSession(opts.sessionId);
  if (!session) return false;

  const runnerId = runnerManager.resolveRunnerId(session.runnerId);
  if (!runnerId) return false;
  const runnerConn = runnerManager.getRunner(runnerId);
  if (!runnerConn || !runnerConn.info.connected) return false;

  const messages = await getMessages(session.id);
  const failedIdx = messages.findIndex((m) => m.id === opts.failedMessageId);
  const priorMessages = failedIdx >= 0 ? messages.slice(0, failedIdx) : messages;

  let prompt = opts.prompt?.trim();
  if (!prompt) {
    const lastUserMsg = [...priorMessages].reverse().find(
      (m) => m.role === "user" && m.type !== "user-todo",
    );
    prompt = (lastUserMsg?.prompt || lastUserMsg?.content)?.trim();
  }
  if (!prompt) return false;

  const systemMessageId = crypto.randomUUID();
  const agentModels = await getAgentModelsConfig();
  const explicitNonFreeModel = session.agentType === "opencode" && isOpencodeFreeModel(session.model, agentModels.opencode)
    ? undefined
    : session.model;

  const resolved: ResolvedAgent | null = await resolveAgentType(session.agentType, runnerConn.info.agents ?? [], {
    opencodeQuotaRef: runnerConn.info.quotaAgents?.find((entry) => entry.Type === "opencode") ?? null,
    prompt,
    autoagentLog: (text) => appendAutoagentLog(session.id, systemMessageId, text, session.tokenUuid),
    automodelLog: (text) => appendAutomodelLog(session.id, systemMessageId, text, session.tokenUuid),
    once: session.once,
    model: explicitNonFreeModel,
    freeModelsFirst: false,
    context: session.once ? undefined : await buildEffortContext(session.id, priorMessages),
  });
  if (!resolved) return false;
  if (resolved.agentType === "opencode" && isOpencodeFreeModel(resolved.model, agentModels.opencode)) {
    return false;
  }

  const fallbackReturn = await addMessage({
    sessionId: session.id,
    role: "system",
    content: "⚠️ OpenCode free model quota exhausted — retrying with normal agent/model selection.",
    type: "agent-return",
    parentId: opts.failedMessageId,
    rawExitCode: opts.rawExitCode,
    statusOverride: opts.statusOverride,
    failureKind: "quota_exhausted",
    overrideReason: opts.overrideReason,
  });
  eventBus.publish({ type: "message_added", payload: fallbackReturn });

  const resolvedType = resolved.agentType;
  const priorRuns = priorMessages.filter((m) => m.type === "agent-run" && m.resolvedAgentType);
  const lastPriorRun = priorRuns[priorRuns.length - 1];
  const prevResolvedType = lastPriorRun?.resolvedAgentType;
  const isAgentSwitch = !!prevResolvedType && prevResolvedType !== resolvedType;
  const isResume = isAgentSwitch
    ? priorRuns.some((m) => m.resolvedAgentType === resolvedType)
    : priorRuns.length > 0;

  let effectivePrompt = prompt;
  if (isAgentSwitch) {
    const ctx = await buildCrossAgentContext(session.id, resolvedType, priorMessages);
    if (ctx) effectivePrompt = `${ctx}\n\n${effectivePrompt}`;
  }

  const agent = getAgent(resolvedType);
  const fullPrompt = agent.buildPrompt(effectivePrompt);
  const command = agent.getCommand({
    prompt: effectivePrompt,
    repoPath: session.repoPath,
    sessionId: session.id,
    isResume,
    model: resolved.model,
    effort: resolved.effort,
  });

  const patch: Record<string, any> = {
    status: "running",
    errorMessage: undefined,
    freeModelsFirst: undefined,
  };
  if (session.agentType === "auto") {
    patch.autoLockedAgentType = resolvedType;
    patch.autoLockedAgentModel = resolved.model ?? undefined;
    patch.autoLockedAgentEffort = resolved.effort ?? undefined;
    patch.autoLockedAgyQuotaGroup = resolved.agyQuotaGroup;
  }
  const updatedSession = await updateSession(session.id, patch);
  eventBus.publish({ type: "session_updated", payload: updatedSession });

  await launchSessionAgentRun({
    sessionId: session.id,
    systemMessageId,
    runnerId,
    repoPath: session.repoPath,
    resolved,
    command,
    fullPrompt,
    taskPrompt: prompt,
    taskCreatedAt: Date.now(),
    cache: session.cache,
    tokenUuid: session.tokenUuid,
  });

  return true;
}

/**
 * Automatically retries a failed Cost-First run using the next eligible model in the
 * cost-ordered list (skipping the exhausted quotaScope on quota_exhausted),
 * or falls back to normal agent/model selection when no cost-first candidates remain.
 */
export async function dispatchCostFirstFallback(opts: {
  sessionId: string;
  failedMessageId: string;
  prompt?: string;
  rawExitCode?: number;
  statusOverride?: boolean;
  failureKind?: string;
  overrideReason?: string;
}): Promise<boolean> {
  const session = await getSession(opts.sessionId);
  if (!session) return false;

  const runnerId = runnerManager.resolveRunnerId(session.runnerId);
  if (!runnerId) return false;
  const runnerConn = runnerManager.getRunner(runnerId);
  if (!runnerConn || !runnerConn.info.connected) return false;

  const messages = await getMessages(session.id);
  const failedIdx = messages.findIndex((m) => m.id === opts.failedMessageId);
  const failedMsg = failedIdx >= 0 ? messages[failedIdx] : undefined;
  const priorMessages = failedIdx >= 0 ? messages.slice(0, failedIdx) : messages;

  let prompt = opts.prompt?.trim();
  if (!prompt) {
    const lastUserMsg = [...priorMessages].reverse().find(
      (m) => m.role === "user" && m.type !== "user-todo",
    );
    prompt = (lastUserMsg?.prompt || lastUserMsg?.content)?.trim();
  }
  if (!prompt) return false;

  const agentModels = await getAgentModelsConfig();
  if (
    opts.failureKind === "quota_exhausted" &&
    failedMsg?.resolvedAgentType &&
    failedMsg?.resolvedModel
  ) {
    const scope = getCostQuotaScope(
      failedMsg.resolvedAgentType as ConcreteAgentType,
      failedMsg.resolvedModel,
      agentModels,
    );
    markCostQuotaScopeExhausted(runnerId, scope);
  }

  const triedSet = new Set<string>(failedMsg?.costFirstTriedModels ?? []);
  if (failedMsg?.resolvedAgentType && failedMsg?.resolvedModel) {
    triedSet.add(`${failedMsg.resolvedAgentType}:${failedMsg.resolvedModel}`);
  }
  const triedModels = [...triedSet];

  const systemMessageId = crypto.randomUUID();
  const resolved: ResolvedAgent | null = await resolveAgentType(session.agentType, runnerConn.info.agents ?? [], {
    opencodeQuotaRef: runnerConn.info.quotaAgents?.find((entry) => entry.Type === "opencode") ?? null,
    prompt,
    autoagentLog: (text) => appendAutoagentLog(session.id, systemMessageId, text, session.tokenUuid),
    automodelLog: (text) => appendAutomodelLog(session.id, systemMessageId, text, session.tokenUuid),
    once: session.once,
    model: session.model,
    costFirst: true,
    costFirstRunnerId: runnerId,
    costFirstExcludeModels: triedSet,
    context: session.once ? undefined : await buildEffortContext(session.id, priorMessages),
  });
  if (!resolved) return false;
  if (!resolved.usedCostFirst && resolved.model && triedSet.has(`${resolved.agentType}:${resolved.model}`)) {
    return false;
  }

  const fallbackReturn = await addMessage({
    sessionId: session.id,
    role: "system",
    content: resolved.usedCostFirst
      ? `⚠️ ${failedMsg?.resolvedModel || "Cost-first model"} failed (${opts.failureKind || "error"}) — retrying with next cost-effective model (${resolved.agentType}${resolved.model ? ` / ${resolved.model}` : ""}).`
      : `⚠️ Cost-first candidates exhausted — retrying with normal agent/model selection.`,
    type: "agent-return",
    parentId: opts.failedMessageId,
    rawExitCode: opts.rawExitCode,
    statusOverride: opts.statusOverride,
    failureKind: opts.failureKind as any,
    overrideReason: opts.overrideReason,
  });
  eventBus.publish({ type: "message_added", payload: fallbackReturn });

  const resolvedType = resolved.agentType;
  const priorRuns = priorMessages.filter((m) => m.type === "agent-run" && m.resolvedAgentType);
  const lastPriorRun = priorRuns[priorRuns.length - 1];
  const prevResolvedType = lastPriorRun?.resolvedAgentType;
  const isAgentSwitch = !!prevResolvedType && prevResolvedType !== resolvedType;
  const isResume = isAgentSwitch
    ? priorRuns.some((m) => m.resolvedAgentType === resolvedType)
    : priorRuns.length > 0;

  let effectivePrompt = prompt;
  if (isAgentSwitch) {
    const ctx = await buildCrossAgentContext(session.id, resolvedType, priorMessages);
    if (ctx) effectivePrompt = `${ctx}\n\n${effectivePrompt}`;
  }

  const agent = getAgent(resolvedType);
  const fullPrompt = agent.buildPrompt(effectivePrompt);
  const command = agent.getCommand({
    prompt: effectivePrompt,
    repoPath: session.repoPath,
    sessionId: session.id,
    isResume,
    model: resolved.model,
    effort: resolved.effort,
  });

  const patch: Record<string, any> = {
    status: "running",
    errorMessage: undefined,
  };
  if (session.agentType === "auto") {
    patch.autoLockedAgentType = resolvedType;
    patch.autoLockedAgentModel = resolved.model ?? undefined;
    patch.autoLockedAgentEffort = resolved.effort ?? undefined;
    patch.autoLockedAgyQuotaGroup = resolved.agyQuotaGroup;
  }
  const updatedSession = await updateSession(session.id, patch);
  eventBus.publish({ type: "session_updated", payload: updatedSession });

  await launchSessionAgentRun({
    sessionId: session.id,
    systemMessageId,
    runnerId,
    repoPath: session.repoPath,
    resolved,
    command,
    fullPrompt,
    taskPrompt: prompt,
    taskCreatedAt: Date.now(),
    cache: session.cache,
    tokenUuid: session.tokenUuid,
    costFirstTriedModels: triedModels,
  });

  return true;
}

/**
 * Runs a history command inside a session's context.
 */
export async function dispatchSessionScript(
  sessionId: string,
  command: string,
  opts: { prompt?: string; tokenUuid?: string } = {},
): Promise<ActionResult> {
  const session = await getSession(sessionId);
  if (!session) {
    return { ok: false, error: "Session not found", status: 404 };
  }
  if (!session.projectId) {
    return { ok: false, error: "Session has no project", status: 400 };
  }
  if (!session.noProject && session.repoPath) {
    const runner = runnerManager.getRunner(session.runnerId);
    if (runner) {
      try {
        const exists = await runnerManager.checkPathExists(session.runnerId, session.repoPath);
        if (!exists) {
          return { ok: false, error: "Session path does not exist on runner", status: 400 };
        }
      } catch (err: any) {
        return { ok: false, error: `Failed to verify session path on runner: ${err?.message || String(err)}`, status: 503 };
      }
    }
  }
  const systemMsg = await addMessage({
    sessionId,
    role: "system",
    content: `⚙️ Running script: **${command}**\n\`\`\`bash\n${command}\n\`\`\``,
    type: "script-run",
    prompt: opts.prompt,
    tokenUuid: opts.tokenUuid,
  });
  eventBus.publish({ type: "message_added", payload: systemMsg });

  const updatedSession = await updateSession(sessionId, {
    status: session.status === "running" ? "running" : "script-running",
  });
  eventBus.publish({ type: "session_updated", payload: updatedSession });

  const runnerId = runnerManager.resolveRunnerId(session.runnerId);
  if (!runnerId) {
    return { ok: false, error: "No connected runner available", status: 503 };
  }
  await recordScriptHistory(session.projectId, command);

  const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
  runnerManager.registerTask({
    taskId,
    runnerId,
    sessionId,
    messageId: systemMsg.id,
    type: "script",
    scriptName: command,
    command,
    createdAt: Date.now(),
    tokenUuid: opts.tokenUuid || session.tokenUuid,
  });

  await clearSessionLog(sessionId, systemMsg.id, "script");

  runnerManager
    .sendRequest(runnerId, "exec.script", {
      taskId,
      command,
      workDir: session.repoPath,
      cols: 120,
      rows: 30,
    }, 10_000)
    .then((res: any) => {
      if (res?.pid) runnerManager.updateTaskPid(taskId, res.pid);
    })
    .catch(async (err) => {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const errMsg = await addMessage({
        sessionId,
        role: "system",
        content: `❌ Error: ${errorMessage}`,
        type: "script-return",
        parentId: systemMsg.id,
      });
      const runningScripts = await getRunningSessionScriptRuns(sessionId);
      const hasAgentTask = runnerManager.getAllTasks().some(
        (t) => t.sessionId === sessionId && t.type === "agent" && !t.completedAt,
      );
      const nextStatus = hasAgentTask ? "running" : runningScripts.length > 0 ? "script-running" : "needs_attention";
      const updated = await updateSession(sessionId, {
        status: nextStatus as any,
        errorMessage,
      });
      eventBus.publish({ type: "message_added", payload: errMsg });
      eventBus.publish({ type: "session_updated", payload: updated });
    });

  return { ok: true, messageId: systemMsg.id };
}
