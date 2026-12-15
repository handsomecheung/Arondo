import { getShowAutomationSessions } from "@/lib/automation";
import path from "path";
import os from "os";
import { NextRequest, NextResponse } from "next/server";
import { getSessions, getProjects, deleteSession, archiveSession, createSession, addTodoMessage, getSession, isSessionArchived, getSessionArchiveAgeMs, getAutomationSessionRetentionHours, isOnceCacheKey, type MessageFile } from "@/lib/store";
import { eventBus } from "@/lib/event-bus";
import { runnerManager } from "@/lib/runner-manager";
import { getArondoToken, isValidToken, getUuidByToken } from "@/lib/auth";
import { dispatchCreateSession } from "@/lib/session-actions";
import { getProjectReadiness } from "@/lib/project-readiness";
import { resolveStoredAgentCommand } from "@/lib/agentCommands.server";
import { pickRandomAllowedRunnerId } from "@/lib/runner-selection";

const MAX_SESSION_NAME_LENGTH = 80;

function deriveSessionName(prompt: string, repoPath: string): string {
  if (prompt && prompt.trim()) {
    const firstLine = prompt.trim().split("\n")[0];
    if (firstLine.length > MAX_SESSION_NAME_LENGTH) {
      return firstLine.slice(0, MAX_SESSION_NAME_LENGTH) + "…";
    }
    return firstLine;
  }
  return path.basename(repoPath) || "Untitled";
}

export async function GET(request: NextRequest) {
  const token = getArondoToken(request);
  if (!isValidToken(token)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const sessions = await getSessions();
  const projects = await getProjects();
  const projectsById = new Map(projects.map((p) => [p.id, p]));
  const sessionArchiveAgeMs = await getSessionArchiveAgeMs();
  const automationSessionRetentionHours = await getAutomationSessionRetentionHours();
  const automationSessionMaxAgeMs = automationSessionRetentionHours * 60 * 60 * 1000;
  const showAutomationSessions = await getShowAutomationSessions();

  const valid: typeof sessions = [];
  for (const session of sessions) {
    const isAllowed = await runnerManager.isTokenAllowedForRunnerId(session.runnerId, token);
    if (!isAllowed) {
      continue;
    }

    const isActive = session.status === "running" || session.status === "script-running";
    if (session.automation) {
      const age = Math.max(
        Date.now() - new Date(session.createdAt).getTime(),
        Date.now() - new Date(session.updatedAt).getTime(),
      );
      if (!isActive && age > automationSessionMaxAgeMs) {
        console.log(`[sessions] automation session ${session.id} older than ${automationSessionRetentionHours} hours, deleting`);
        runnerManager.removeTasksForSession(session.id);
        await deleteSession(session.id);
        eventBus.publish({ type: "session_deleted", payload: { id: session.id } });
        continue;
      }
      if (!showAutomationSessions) continue;
    }

    const project = session.projectId ? projectsById.get(session.projectId) : undefined;
    if (session.projectId && !project) {
      console.log(`[sessions] project ${session.projectId} for session ${session.id} no longer exists, deleting session`);
      runnerManager.removeTasksForSession(session.id);
      await deleteSession(session.id);
      eventBus.publish({ type: "session_deleted", payload: { id: session.id } });
      continue;
    }

    const isStale = Date.now() - new Date(session.updatedAt).getTime() > sessionArchiveAgeMs;
    if (!session.automation && !isActive && isStale && session.archivedManually !== false && !session.pinnedAt) {
      console.log(`[sessions] session ${session.id} last updated over ${sessionArchiveAgeMs / (24 * 60 * 60 * 1000)} days ago, archiving`);
      await archiveSession(session.id);
      runnerManager.removeCompletedTasksForSession(session.id);
      eventBus.publish({ type: "session_deleted", payload: { id: session.id } });
      continue;
    }

    valid.push(session);
  }

  return NextResponse.json(valid);
}

export async function POST(req: NextRequest) {
  const token = getArondoToken(req);
  const body = await req.json();
  const { id: idInput, prompt, message, repoPath: repoPathInput, tempDir, automation, noProject: noProjectInput, once, cache, cacheKey: cacheKeyInput, agentType = "auto", runnerId: runnerIdInput, name, isDraft, draftTrigger = "codebaseReady", draftAt, force, files, model, freeModelsFirst, costFirst } = body as {
    id?: string;
    prompt: string;
    message?: string;
    repoPath?: string;
    tempDir?: unknown;
    noProject?: boolean;
    automation?: boolean;
    once?: boolean;
    cache?: "on" | "off";
    cacheKey?: string;
    agentType?: string;
    runnerId?: string;
    name?: string;
    isDraft?: boolean;
    draftTrigger?: "manual" | "codebaseReady" | "at";
    draftAt?: number;
    force?: boolean;
    files?: MessageFile[];
    model?: string;
    freeModelsFirst?: boolean;
    costFirst?: boolean;
  };

  if (idInput !== undefined && typeof idInput === "string" && idInput.trim()) {
    const trimmedId = idInput.trim();
    if ((await getSession(trimmedId)) || isSessionArchived(trimmedId)) {
      return NextResponse.json({ error: "Session already exists" }, { status: 409 });
    }
  }

  if (tempDir !== undefined) {
    return NextResponse.json({ error: "tempDir is no longer supported; use automation instead" }, { status: 400 });
  }

  if (automation !== undefined && typeof automation !== "boolean") {
    return NextResponse.json({ error: "automation must be a boolean" }, { status: 400 });
  }
  if (automation && (noProjectInput || repoPathInput)) {
    return NextResponse.json({ error: "automation cannot be used with noProject or repoPath" }, { status: 400 });
  }
  const noProject = automation || noProjectInput;

  if (once && !automation) {
    return NextResponse.json({ error: "once can only be used when automation is set" }, { status: 400 });
  }

  if (freeModelsFirst !== undefined && typeof freeModelsFirst !== "boolean") {
    return NextResponse.json({ error: "freeModelsFirst must be a boolean" }, { status: 400 });
  }
  if (costFirst !== undefined && typeof costFirst !== "boolean") {
    return NextResponse.json({ error: "costFirst must be a boolean" }, { status: 400 });
  }

  if (cache !== undefined && cache !== "off") {
    if (cache !== "on") {
      return NextResponse.json({ error: "cache must be on or off" }, { status: 400 });
    }
    if (!once) {
      return NextResponse.json({ error: "cache can only be used when once is set" }, { status: 400 });
    }
  }

  // Clients that attach files fingerprint the prompt and the file contents into
  // a cache key, because the agent prompt contains per-run upload paths.
  const cacheKey = cacheKeyInput === undefined || cacheKeyInput === "" ? undefined : cacheKeyInput;
  if (cacheKey !== undefined) {
    if (cache !== "on") {
      return NextResponse.json({ error: "cacheKey can only be used when cache is on" }, { status: 400 });
    }
    if (!isOnceCacheKey(cacheKey)) {
      return NextResponse.json({ error: "cacheKey must be a 64-character sha256 hex string" }, { status: 400 });
    }
  }

  if (isDraft && draftTrigger === "at" && (typeof draftAt !== "number" || draftAt <= Date.now())) {
    return NextResponse.json({ error: "draftAt must be a timestamp in the future" }, { status: 400 });
  }

  const isBlank = !prompt || !prompt.trim();

  if (noProject && repoPathInput) {
    return NextResponse.json({ error: "repoPath must not be provided when noProject is set" }, { status: 400 });
  }
  if (!noProject && !repoPathInput) {
    return NextResponse.json({ error: "repoPath is required" }, { status: 400 });
  }

  let runnerId = runnerIdInput;
  if (!runnerId) {
    if (!noProject && agentType !== "decision") {
      return NextResponse.json({ error: "runnerId is required" }, { status: 400 });
    }
    if (agentType !== "decision") {
      runnerId = await pickRandomAllowedRunnerId(token);
      if (!runnerId) {
        return NextResponse.json({ error: "No available runners" }, { status: 400 });
      }
    }
  }

  if (runnerId) {
    const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
    if (!isAllowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  const run = runnerId ? runnerManager.getRunner(runnerId) : null;
  if (!run && agentType !== "decision") {
    return NextResponse.json({ error: "Runner not found or disconnected" }, { status: 400 });
  }

  let repoPath = repoPathInput as string;
  if (noProject) {
    if (agentType === "decision") {
      repoPath = os.tmpdir();
    } else {
      try {
        const result = await runnerManager.sendRequest(
          runnerId!,
          "fs.mkdtemp",
          automation ? { purpose: "automation-session" } : { purpose: "no-project-session" },
        );
        repoPath = result.path;
      } catch (error: any) {
        return NextResponse.json({ error: error.message || "Failed to create temp directory" }, { status: 500 });
      }
    }
  }

  const displayMessage = message?.trim() || prompt?.trim() || "";
  const resolvedPrompt = !message && prompt
    ? await resolveStoredAgentCommand(prompt, runnerId || "", repoPath)
    : null;
  const effectivePrompt = resolvedPrompt ?? prompt;

  if (isBlank) {
    const session = await createSession({
      id: typeof idInput === "string" && idInput.trim() ? idInput.trim() : undefined,
      status: "idle",
      name: name?.trim() || deriveSessionName("", repoPath),
      agentType,
      model: model?.trim() || undefined,
      freeModelsFirst: freeModelsFirst ? true : undefined,
      costFirst: costFirst ? true : undefined,
      repoPath,
      runnerId: runnerId || "",
      tokenUuid: getUuidByToken(token) || undefined,
      once: once ? true : undefined,
      cache: cache === "on" ? "on" : undefined,
      cacheKey,
    }, { noProject, automation });
    eventBus.publish({ type: "session_updated", payload: session });
    return NextResponse.json(session, { status: 201 });
  }

  if (isDraft) {
    const trimmedPrompt = effectivePrompt.trim();
    const trimmedMessage = displayMessage;
    const session = await createSession({
      id: typeof idInput === "string" && idInput.trim() ? idInput.trim() : undefined,
      status: "idle",
      name: name?.trim() || deriveSessionName(trimmedMessage, repoPath),
      agentType,
      model: model?.trim() || undefined,
      freeModelsFirst: freeModelsFirst ? true : undefined,
      costFirst: costFirst ? true : undefined,
      repoPath,
      runnerId: runnerId || "",
      tokenUuid: getUuidByToken(token) || undefined,
      once: once ? true : undefined,
      cache: cache === "on" ? "on" : undefined,
      cacheKey,
    }, { noProject, automation });
    const todoMessage = await addTodoMessage(session.id, {
      content: trimmedMessage,
      prompt: trimmedPrompt,
      trigger:
        draftTrigger === "at"
          ? { kind: "at", timestamp: draftAt }
          : { kind: draftTrigger === "manual" ? "manual" : "codebaseReady" },
      tokenUuid: getUuidByToken(token) || undefined,
      files,
    });
    const updated = (await getSession(session.id)) || session;
    eventBus.publish({ type: "session_updated", payload: updated });
    eventBus.publish({ type: "message_added", payload: todoMessage });
    return NextResponse.json(updated, { status: 201 });
  }

  if (!force && !noProject && agentType !== "decision") {
    const { dirty, busy } = await getProjectReadiness(runnerId!, repoPath);
    if (dirty || busy) {
      return NextResponse.json({ needsConfirmation: true, reason: { dirty, busy } }, { status: 409 });
    }
  }

  const result = await dispatchCreateSession(runnerId || "", repoPath, agentType, effectivePrompt, {
    id: typeof idInput === "string" && idInput.trim() ? idInput.trim() : undefined,
    name,
    tokenUuid: getUuidByToken(token) || undefined,
    displayMessage,
    automation,
    noProject,
    once,
    cache,
    cacheKey,
    files,
    model: model?.trim() || undefined,
    freeModelsFirst: freeModelsFirst ? true : undefined,
    costFirst: costFirst ? true : undefined,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result.session, { status: 201 });
}

export const dynamic = "force-dynamic";
