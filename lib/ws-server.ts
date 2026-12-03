import { IncomingMessage } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { eventBus, SseEvent } from "./event-bus";
import { runnerManager } from "./runner-manager";
import { isValidToken } from "./auth";
import { getShowAutomationSessions } from "./automation";

const shellToRunner = new Map<string, string>();
const pendingSpawns = new Map<string, Promise<any>>();

const EVENT_TYPE_MAP: Record<string, string> = {
  session_updated: "session:updated",
  message_added: "message:added",
  message_updated: "message:updated",
  session_deleted: "session:deleted",
  terminal_output: "terminal:output",
  terminal_exit: "terminal:exit",
  shell_output: "shell:output",
  shell_exit: "shell:exit",
  shell_status: "shell:status",
  gen_updated: "gen:updated",
};

const HEARTBEAT_INTERVAL = 30_000;

export function setupWebSocketServer(wss: WebSocketServer): void {
  const wsClients = new Map<WebSocket, string | null>();
  const uiClients = new Set<WebSocket>();

  eventBus.subscribe((event: SseEvent) => {
    if (event.type === "session_deleted") {
      const sessionId = event.payload.id;
      if (sessionId) {
        const shellId = `shell-${sessionId}`;
        const runnerId = shellToRunner.get(shellId);
        if (runnerId) {
          runnerManager.sendFire(runnerId, "exec.cancel", {
            taskId: shellId,
            signal: "SIGKILL",
          });
          shellToRunner.delete(shellId);
        }
      }
    } else if (event.type === "shell_exit") {
      const shellId = event.payload.shellId;
      if (shellId) {
        shellToRunner.delete(shellId);
      }
    }

    const wsType = EVENT_TYPE_MAP[event.type];
    if (!wsType) return;
    const isTerminalEvent = wsType.startsWith("terminal:");
    const isShellEvent = wsType.startsWith("shell:");
    const msg = JSON.stringify(
      isTerminalEvent || isShellEvent
        ? { type: wsType, ...event.payload }
        : { type: wsType, payload: event.payload }
    );
    const openClients = Array.from(wsClients.entries()).filter(
      ([ws]) => ws.readyState === WebSocket.OPEN
    );
    if (wsType === "terminal:output") {
      if (openClients.length === 0) {
        console.warn(`[ws-server] ${wsType} event but no connected browser clients`);
      }
    }

    // Resolve runnerId and tokenUuid for authorization checks
    let runnerId: string | undefined = event.payload?.runnerId;
    let sessionTokenUuid: string | undefined = event.payload?.tokenUuid;
    let automation = event.payload?.automation === true;

    const resolveAndBroadcast = async () => {
      if ((!runnerId || !sessionTokenUuid) && event.payload) {
        const sid = event.payload.sessionId || event.payload.id;
        if (sid) {
          const { getSession } = await import("./store");
          const session = await getSession(sid);
          if (session) {
            automation = session.automation === true;
            if (!runnerId) runnerId = session.runnerId;
            if (!sessionTokenUuid) sessionTokenUuid = session.tokenUuid;
          }
        } else if (event.payload.projectId) {
          const { getProject } = await import("./store");
          const project = await getProject(event.payload.projectId);
          if (project && !runnerId) runnerId = project.runnerId;
        }
      }

      const hideAutomation = automation && !(await getShowAutomationSessions());
      for (const [ws, clientToken] of openClients) {
        if (hideAutomation && uiClients.has(ws)) continue;
        let allowed = true;
        if (event.type === "gen_updated" && !sessionTokenUuid) {
          allowed = isValidToken(clientToken);
        } else if (sessionTokenUuid) {
          const { getUuidByToken } = await import("./auth");
          const clientId = getUuidByToken(clientToken);
          allowed = clientId === sessionTokenUuid;
        } else if (runnerId) {
          allowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, clientToken);
        } else {
          allowed = !runnerManager.isTokenRequired();
        }

        if (allowed) {
          ws.send(msg);
        }
      }
    };

    resolveAndBroadcast().catch((err) => {
      console.error("[ws-server] broadcast error:", err);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wsClients.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }
  }, HEARTBEAT_INTERVAL);

  wss.on("close", () => clearInterval(heartbeat));

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    if (new URL(req.url || "/ws", "http://localhost").searchParams.get("ui") === "1") {
      uiClients.add(ws);
      ws.once("close", () => uiClients.delete(ws));
    }
    const protocolHeader = req.headers["sec-websocket-protocol"];
    let token: string | null = null;
    if (typeof protocolHeader === "string") {
      const parts = protocolHeader.split(",").map((p) => p.trim());
      if (parts[0] === "arondo-token" && parts[1]) {
        token = parts[1];
      }
    }

    if (!isValidToken(token)) {
      ws.close(4001, "Unauthorized: Invalid access token");
      return;
    }
    wsClients.set(ws, token);

    const shellIds = new Set<string>();
    ws.send(JSON.stringify({ type: "connected" }));

    ws.on("message", async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const { type, sessionId, messageId } = msg;

      switch (type) {
        case "terminal:input": {
          const taskId = runnerManager.getTaskIdByPtyKey(sessionId, messageId);
          if (!taskId) {
            console.warn(`[ws-server] terminal:input: no task for ptyKey ${sessionId}:${messageId}`);
            break;
          }
          const runnerId = runnerManager.getRunnerForTask(taskId);
          if (!runnerId) {
            console.warn(`[ws-server] terminal:input: no runner for task ${taskId}`);
            break;
          }

          const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
          if (!isAllowed) {
            console.warn(`[ws-server] unauthorized terminal:input for runner ${runnerId}`);
            break;
          }

          runnerManager.sendFire(runnerId, "pty.input", {
            taskId,
            data: msg.data,
          });
          break;
        }
        case "terminal:resize": {
          const taskId = runnerManager.getTaskIdByPtyKey(sessionId, messageId);
          if (taskId) {
            const runnerId = runnerManager.getRunnerForTask(taskId);
            if (runnerId) {
              const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
              if (!isAllowed) {
                console.warn(`[ws-server] unauthorized terminal:resize for runner ${runnerId}`);
                break;
              }

              runnerManager.sendFire(runnerId, "pty.resize", {
                taskId,
                cols: msg.cols,
                rows: msg.rows,
              });
            }
          }
          break;
        }
        case "terminal:attach": {
          break;
        }

        case "shell:spawn": {
          const shellId = msg.shellId
            ? String(msg.shellId)
            : msg.sessionId
              ? `shell-${msg.sessionId}`
              : `shell-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const runnerId = msg.runnerId
            ? runnerManager.resolveRunnerId(msg.runnerId)
            : runnerManager.getRunnerForShell(shellId);

          if (runnerId) {
            const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
            if (!isAllowed) {
              console.warn(`[ws-server] unauthorized shell:spawn for runner ${runnerId}`);
              break;
            }

            if (pendingSpawns.has(shellId)) {
              console.warn(`[ws-server] spawn request ignored because spawning is already in progress for shell ${shellId}`);
              break;
            }

            const knownRunnerId = shellToRunner.get(shellId) || runnerManager.getRunnerForShell(shellId);
            if (knownRunnerId === runnerId) {
              shellToRunner.set(shellId, runnerId);
              // Shell already exists on this runner, reconnect (attach) and replay buffer
              shellIds.add(shellId);
              const promise = runnerManager
                .sendRequest(runnerId, "pty.buffer", { taskId: shellId })
                .then((res: any) => {
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: "shell:spawned", shellId }));
                  }
                  if (res && res.data) {
                    const data = Buffer.from(res.data, "base64").toString("utf-8");
                    if (ws.readyState === WebSocket.OPEN) {
                      ws.send(JSON.stringify({ type: "shell:output", shellId, data }));
                    }
                  }
                })
                .catch((err) => {
                  console.warn(`[ws-server] Failed to get PTY buffer for ${shellId}, spawning a new one:`, err.message);
                  
                  // Spawn a new shell since the previous one doesn't exist on the runner anymore
                  const cwd = msg.cwd || "";
                  return runnerManager
                    .sendRequest(runnerId, "shell.spawn", {
                      taskId: shellId,
                      workDir: cwd,
                      cols: msg.cols || 120,
                      rows: msg.rows || 30,
                    })
                    .then(() => {
                      shellToRunner.set(shellId, runnerId);
                      runnerManager.registerShellMeta(shellId, {
                        runnerId,
                        sessionId: msg.sessionId,
                        workDir: cwd || undefined,
                      });
                      if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: "shell:spawned", shellId }));
                      }
                    })
                    .catch((spawnErr) => {
                      console.error(`[ws-server] Failed to spawn shell on runner ${runnerId} after buffer error:`, spawnErr);
                      if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: "shell:exit", shellId, code: 1 }));
                      }
                    });
                });

              pendingSpawns.set(shellId, promise);
              promise.finally(() => pendingSpawns.delete(shellId));
            } else {
              // Spawn a new shell
              const cwd = msg.cwd || "";
              const promise = runnerManager
                .sendRequest(runnerId, "shell.spawn", {
                  taskId: shellId,
                  workDir: cwd,
                  cols: msg.cols || 120,
                  rows: msg.rows || 30,
                })
                .then(() => {
                  shellToRunner.set(shellId, runnerId);
                  runnerManager.registerShellMeta(shellId, {
                    runnerId,
                    sessionId: msg.sessionId,
                    workDir: cwd || undefined,
                  });
                  shellIds.add(shellId);
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: "shell:spawned", shellId }));
                  }
                })
                .catch((err) => {
                  console.error(`[ws-server] Failed to spawn shell on runner ${runnerId}:`, err);
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: "shell:exit", shellId, code: 1 }));
                  }
                });

              pendingSpawns.set(shellId, promise);
              promise.finally(() => pendingSpawns.delete(shellId));
            }
          } else {
            console.warn(`[ws-server] Cannot spawn shell: runner ${msg.runnerId || "unknown"} is offline or not specified`);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "shell:spawned", shellId }));
              ws.send(
                JSON.stringify({
                  type: "shell:output",
                  shellId,
                  data: "\r\n\x1b[31mError: Runner is offline. Cannot open terminal.\x1b[0m\r\n",
                })
              );
              ws.send(JSON.stringify({ type: "shell:exit", shellId, code: 1 }));
            }
          }
          break;
        }
        case "shell:input": {
          if (msg.shellId) {
            const runnerId = shellToRunner.get(msg.shellId) || runnerManager.getRunnerForShell(msg.shellId);
            if (runnerId) {
              const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
              if (!isAllowed) {
                console.warn(`[ws-server] unauthorized shell:input for runner ${runnerId}`);
                break;
              }

              runnerManager.sendFire(runnerId, "pty.input", {
                taskId: msg.shellId,
                data: msg.data,
              });
            }
          }
          break;
        }
        case "shell:resize": {
          if (msg.shellId) {
            const runnerId = shellToRunner.get(msg.shellId) || runnerManager.getRunnerForShell(msg.shellId);
            if (runnerId) {
              const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
              if (!isAllowed) {
                console.warn(`[ws-server] unauthorized shell:resize for runner ${runnerId}`);
                break;
              }

              runnerManager.sendFire(runnerId, "pty.resize", {
                taskId: msg.shellId,
                cols: msg.cols,
                rows: msg.rows,
              });
            }
          }
          break;
        }
        case "shell:kill": {
          if (msg.shellId) {
            const runnerId = shellToRunner.get(msg.shellId) || runnerManager.getRunnerForShell(msg.shellId);
            if (runnerId) {
              const isAllowed = await runnerManager.isTokenAllowedForRunnerId(runnerId, token);
              if (!isAllowed) {
                console.warn(`[ws-server] unauthorized shell:kill for runner ${runnerId}`);
                break;
              }

              runnerManager.sendFire(runnerId, "exec.cancel", {
                taskId: msg.shellId,
                signal: "SIGKILL",
              });
              shellToRunner.delete(msg.shellId);
            }
            shellIds.delete(msg.shellId);
          }
          break;
        }
      }
    });

    ws.on("close", () => {
      shellIds.clear();
      wsClients.delete(ws);
    });
  });
}
