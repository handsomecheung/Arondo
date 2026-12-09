"use client";

import { useEffect, useMemo, useState } from "react";
import type { Project, Session, Runner, TaskItem } from "@/types/home";
import type { AgentCommand } from "@/lib/agentCommands";
import AgentCommandsManager from "@/components/AgentCommandsManager";
import ScriptExecCard from "@/components/ScriptExecCard";
import { formatDuration } from "@/lib/homeUtils";
import { IconPlus, IconTrash, IconMoreVertical, IconFileSearch, IconTerminal, IconCommit, IconPlay, IconFolder, IconArrowLeft } from "@/components/Icons";

interface ProjectPanelProps {
  project: Project;
  projectSessions: Session[];
  projectAgentCommands: AgentCommand[];
  scriptHistory: Record<string, number>;
  runners: Runner[];
  runningScripts?: TaskItem[];
  ws?: WebSocket | null;
  menuOpen: boolean;
  menuRef: React.RefObject<HTMLDivElement | null>;
  onSetMenuOpen: (v: boolean) => void;
  onNewSession: () => void;
  onDeleteProject: () => void;
  onOpenFileBrowser: () => void;
  onOpenShellModal: () => void;
  onOpenProjectScriptCommand: (command?: string) => void;
  onRunProjectScript: (command: string) => void;
  onSelectProjectScriptFile: () => void;
  onSaveAgentCommand: (command: AgentCommand) => Promise<void>;
  onDeleteAgentCommand: (command: string) => Promise<void>;
  onConfirmDeleteAgentCommand: (command: string, onConfirm: () => Promise<void>) => void;
  onSelectSession: (id: string) => void;
  onShowDiff: () => void;
  onShowCommits: () => void;
  isCheckingGitChanges: boolean;
  hasGitChanges: boolean;
  isGitRepo: boolean;
  onBack?: () => void;
  previousSessionId?: string | null;
  onStopScript?: (messageId: string) => void;
  onViewLog?: (messageId: string) => void;
  onShowCommand?: (command: string) => void;
}

export default function ProjectPanel({
  project, projectSessions, projectAgentCommands, scriptHistory, runners, runningScripts, ws, menuOpen, menuRef, onSetMenuOpen,
  onNewSession, onDeleteProject, onOpenFileBrowser, onOpenShellModal, onSaveAgentCommand,
  onDeleteAgentCommand, onConfirmDeleteAgentCommand, onSelectSession, onShowDiff, onShowCommits,
  isCheckingGitChanges, hasGitChanges, isGitRepo, onOpenProjectScriptCommand, onRunProjectScript, onSelectProjectScriptFile,
  onBack, previousSessionId, onStopScript, onViewLog, onShowCommand,
}: ProjectPanelProps) {
  const folderName = project.repoPath.split("/").pop() || project.repoPath;
  const projectRunner = runners.find((runner) => runner.id === project.runnerId);
  const [runScriptMenuOpen, setRunScriptMenuOpen] = useState(false);
  const [taskTimeTicker, setTaskTimeTicker] = useState(() => Date.now());

  useEffect(() => {
    if (!runningScripts || runningScripts.length === 0) return;
    const interval = setInterval(() => setTaskTimeTicker(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [runningScripts?.length]);

  const topHistoryCommands = useMemo(() => Object.entries(scriptHistory)
    .sort(([, countA], [, countB]) => countB - countA)
    .slice(0, 5)
    .map(([command]) => command), [scriptHistory]);

  const { pathStart, pathEnd } = useMemo(() => {
    const raw = project.repoPath;
    const segments = raw.split("/").filter(Boolean);
    if (segments.length <= 1) {
      return { pathStart: raw, pathEnd: "" };
    }
    const lastTwo = `/${segments[segments.length - 2]}/${segments[segments.length - 1]}`;
    const end = (segments.length >= 3 && lastTwo.length <= 25)
      ? lastTwo
      : `/${segments[segments.length - 1]}`;
    const start = raw.slice(0, raw.length - end.length);
    return { pathStart: start, pathEnd: end };
  }, [project.repoPath]);

  return <div className="project-detail-container">
    <div style={{ borderBottom: "1px solid var(--border)", paddingBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
          {onBack && (
            <button
              type="button"
              className="menu-trigger-btn"
              onClick={onBack}
              id="project-back-btn"
              title="Back"
              aria-label="Back"
              style={{ flexShrink: 0 }}
            >
              <IconArrowLeft />
            </button>
          )}
          <h2 style={{ fontSize: 20, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{folderName}</h2>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>
          <button className="new-task-btn" onClick={onNewSession} style={{ padding: "8px 16px", fontSize: 13 }}><IconPlus /> New Session</button>
          <div ref={menuRef} style={{ position: "relative" }}>
            <button className="menu-trigger-btn" onClick={() => onSetMenuOpen(!menuOpen)} id="project-menu-btn" title="Project Menu"><IconMoreVertical /></button>
            {menuOpen && <div className="session-dropdown-menu">
              <button className="menu-item" disabled={!isGitRepo || isCheckingGitChanges || !hasGitChanges} onClick={() => { onSetMenuOpen(false); onShowDiff(); }} id="menu-show-diff">
                🔍 {isCheckingGitChanges ? "Show Changes" : hasGitChanges ? "Show Changes" : "No Changes"}
              </button>
              {isGitRepo && <button className="menu-item" onClick={() => { onSetMenuOpen(false); onShowCommits(); }} id="menu-show-commits"><IconCommit /> Show Commits</button>}
              <button className="menu-item" disabled={!projectRunner?.connected} onClick={() => { onOpenFileBrowser(); onSetMenuOpen(false); }}><IconFileSearch /> File Browser</button>
              <button className="menu-item" disabled={!projectRunner?.connected} onClick={() => { onOpenShellModal(); onSetMenuOpen(false); }}><IconTerminal /> Open Terminal</button>
              <button className="menu-item danger" onClick={() => { onSetMenuOpen(false); onDeleteProject(); }}><IconTrash /> Delete Project</button>
            </div>}
          </div>
        </div>
      </div>
      <div style={{ marginTop: 8 }}>
        <button
          type="button"
          onClick={onOpenFileBrowser}
          disabled={!projectRunner?.connected}
          title={!projectRunner?.connected ? "Runner is offline" : `Browse ${project.repoPath}`}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "2px 6px",
            marginLeft: -6,
            background: "none",
            border: "none",
            borderRadius: "var(--radius-sm)",
            color: projectRunner?.connected ? "var(--text-muted)" : "var(--text-disabled, #888)",
            fontSize: 12,
            fontFamily: "monospace",
            cursor: projectRunner?.connected ? "pointer" : "not-allowed",
            textAlign: "left",
            maxWidth: "100%",
            transition: "color 0.15s, background 0.15s",
          }}
          onMouseEnter={(e) => {
            if (projectRunner?.connected) {
              e.currentTarget.style.color = "var(--text-primary)";
              e.currentTarget.style.background = "var(--bg-elevated)";
            }
          }}
          onMouseLeave={(e) => {
            if (projectRunner?.connected) {
              e.currentTarget.style.color = "var(--text-muted)";
              e.currentTarget.style.background = "none";
            }
          }}
        >
          <span style={{ display: "inline-flex", flexShrink: 0 }}><IconFolder /></span>
          <span style={{ display: "inline-flex", minWidth: 0, overflow: "hidden", maxWidth: "100%" }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 1, minWidth: 0 }}>
              {pathStart}
            </span>
            {pathEnd && (
              <span style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
                {pathEnd}
              </span>
            )}
          </span>
        </button>
      </div>
    </div>

    <div className="project-section-block">
      <AgentCommandsManager title="Project Agent Commands" description="Project-specific slash commands saved to agent-commands.json in this project." commands={projectAgentCommands} canEdit onSave={onSaveAgentCommand} onDelete={onDeleteAgentCommand} onRequestDeleteConfirm={onConfirmDeleteAgentCommand} />
    </div>

    <div className="project-section-block project-scripts-section">
      <div className="project-section-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h3 className="project-section-title">Scripts</h3>
          {runningScripts && runningScripts.length > 0 && (
            <span className="project-section-count" style={{ color: "var(--accent, #3b82f6)" }}>
              {runningScripts.length}
            </span>
          )}
        </div>
        <div style={{ position: "relative" }}>
          <button
            className="new-task-btn"
            onClick={() => setRunScriptMenuOpen((open) => !open)}
            disabled={!projectRunner?.connected}
            style={{ padding: "6px 14px", fontSize: 12 }}
          >
            <IconPlay /> Run Script
          </button>
          {runScriptMenuOpen && (
            <div className="session-dropdown-menu script-history-menu" style={{ right: 0, top: "calc(100% + 6px)", zIndex: 20 }}>
              {topHistoryCommands.map((command) => (
                <button
                  key={command}
                  className="menu-item"
                  title={command}
                  onClick={() => { setRunScriptMenuOpen(false); onRunProjectScript(command); }}
                >
                  <span className="menu-item-label">{command}</span>
                </button>
              ))}
              <button className="menu-item" onClick={() => { setRunScriptMenuOpen(false); onSelectProjectScriptFile(); }}>
                <IconFileSearch /> Select
              </button>
              <button className="menu-item" onClick={() => { setRunScriptMenuOpen(false); onOpenProjectScriptCommand(); }}>
                <IconPlay /> Enter command
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="project-section-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ color: "var(--text-secondary)", fontSize: 13 }}>
          Run a command in this project. Commands are saved to the project script history.
        </div>
        {runningScripts && runningScripts.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {runningScripts.map((task) => {
              const elapsedMs = taskTimeTicker - task.createdAt;
              const statusText = task.waitingForInput
                ? "Waiting for input"
                : `Running (${formatDuration(elapsedMs)})...`;
              return (
                <ScriptExecCard
                  key={task.id}
                  item={{
                    id: task.id,
                    type: "script",
                    title: task.scriptName || task.command || task.name.replace(/^Script:\s*/, ""),
                    status: "running",
                    statusText,
                    command: task.command,
                    messageId: task.messageId,
                    waitingForInput: task.waitingForInput,
                  }}
                  sessionId=""
                  projectId={project.id}
                  ws={ws}
                  showLogInline={true}
                  onViewLog={task.messageId && onViewLog ? () => onViewLog(task.messageId!) : undefined}
                  onShowCommand={task.command && onShowCommand ? () => onShowCommand(task.command!) : undefined}
                  onStopTask={task.messageId && onStopScript ? () => onStopScript(task.messageId!) : undefined}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>

    <div className="project-section-block">
      <div className="project-section-header">
        <h3 className="project-section-title">Sessions</h3>
        <span className="project-section-count">{projectSessions.length}</span>
      </div>
      <div className="project-section-body">
        {projectSessions.length === 0 ? (
          <div style={{ padding: "32px 16px", textAlign: "center", border: "1px dashed var(--border)", borderRadius: "var(--radius-md)", color: "var(--text-muted)" }}>
            No sessions created for this project yet.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {projectSessions.map((session) => {
              const isPrevious = Boolean(previousSessionId && session.id === previousSessionId);
              return (
                <div
                  key={session.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: 12,
                    background: isPrevious ? "var(--bg-surface)" : "var(--bg-elevated)",
                    border: isPrevious ? "1px solid var(--accent, #3b82f6)" : "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    cursor: "pointer",
                    transition: "background 0.2s, border-color 0.2s",
                  }}
                  onClick={() => onSelectSession(session.id)}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-surface)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = isPrevious ? "var(--bg-surface)" : "var(--bg-elevated)"; }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className={`task-status-badge ${session.status}`}>
                        {session.status === "needs_attention" ? "attention" : session.status}
                      </span>
                      {isPrevious && (
                        <span
                          className="task-status-badge"
                          style={{
                            background: "rgba(59, 130, 246, 0.15)",
                            color: "var(--accent, #3b82f6)",
                            border: "1px solid var(--accent, #3b82f6)",
                          }}
                        >
                          Previous
                        </span>
                      )}
                    </div>
                    <span style={{ fontSize: 13, color: "var(--text-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {session.name || "Untitled"}
                    </span>
                  </div>
                  <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 16 }}>
                    {new Date(session.createdAt).toLocaleDateString()}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  </div>;
}
