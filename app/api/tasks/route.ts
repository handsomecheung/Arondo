import { getShowAutomationSessions } from "@/lib/automation";
import { NextRequest, NextResponse } from "next/server";
import { runnerManager } from "@/lib/runner-manager";
import { getArondoToken, isValidToken } from "@/lib/auth";
import { getMessages, getProjects, getSessions, isGenSubSessionId, isSessionArchived } from "@/lib/store";

export async function GET(request: NextRequest) {
  const token = getArondoToken(request);
  if (!isValidToken(token)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [sessions, projects] = await Promise.all([getSessions(), getProjects()]);
  const sessionsById = new Map(sessions.map((session) => [session.id, session]));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const tasks = runnerManager.getAllTasks();
  const showAutomationSessions = await getShowAutomationSessions();

  const filtered = [];
  for (const task of tasks) {
    if (task.sessionId && isGenSubSessionId(task.sessionId)) continue;
    const session = task.sessionId ? sessionsById.get(task.sessionId) : undefined;
    if (session?.automation && !showAutomationSessions) continue;
    const projectId = task.projectId || session?.projectId;
    if (projectId) {
      const project = projectsById.get(projectId);
      if (!project) {
        continue;
      }
    }

    if (session?.projectId) {
      const project = projectsById.get(session.projectId);
      if (!project) {
        continue;
      }
    }

    if (task.sessionId && isSessionArchived(task.sessionId)) {
      continue;
    }
    const isAllowed = await runnerManager.isTokenAllowedForRunnerId(task.runnerId, token);
    if (isAllowed) {
      filtered.push(task);
    }
  }

  const tasksWithInputState = await Promise.all(
    filtered.map(async (task) => {
      if (task.type !== "script" || !task.messageId) return task;
      const messages = await getMessages(task.sessionId, task.projectId);
      const message = messages.find((item) => item.id === task.messageId);
      return { ...task, waitingForInput: message?.waitingForInput ?? task.waitingForInput };
    }),
  );

  const busyShells = runnerManager.getBusyShells();
  const terminalTasks = [];
  for (const shell of busyShells) {
    if (shell.sessionId && isGenSubSessionId(shell.sessionId)) continue;
    const session = shell.sessionId ? sessionsById.get(shell.sessionId) : undefined;
    if (session?.automation && !showAutomationSessions) continue;
    if (shell.sessionId && isSessionArchived(shell.sessionId)) continue;
    const projectId = shell.projectId || session?.projectId;
    if (projectId && !projectsById.has(projectId)) continue;
    const isAllowed = await runnerManager.isTokenAllowedForRunnerId(shell.runnerId, token);
    if (!isAllowed) continue;
    terminalTasks.push({
      taskId: shell.taskId,
      runnerId: shell.runnerId,
      sessionId: shell.sessionId || "",
      messageId: "",
      type: "terminal" as const,
      pid: shell.pid,
      createdAt: shell.busySince,
      command: shell.command,
      workDir: shell.workDir,
      projectId,
    });
  }

  return NextResponse.json([...tasksWithInputState, ...terminalTasks]);
}

export const dynamic = "force-dynamic";
