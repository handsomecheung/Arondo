"use client";

import { useState, useRef, useEffect } from "react";
import { IconClaude, IconAntigravity, IconCodex, IconOpencode, IconPi, IconTerminal, IconChevronDown } from "@/components/Icons";
import { useTaskMenuPlacement } from "@/components/useTaskMenuPlacement";
import type { AutoModelEffort } from "@/lib/llm/automodel/types";

export interface ExecCardItem {
  id: string;
  type: "agent" | "script" | "command" | "terminal";
  agentType?: string;
  title: string;
  model?: string;
  effort?: AutoModelEffort;
  subtitle?: string;
  status: "running" | "done" | "error" | "stopped";
  statusText: string;
  command?: string;
  messageId?: string;
  timestamp?: string;
  waitingForInput?: boolean;
  exitCode?: number;
  rawExitCode?: number;
  statusOverride?: boolean;
  failureKind?: string;
  overrideReason?: string;
}

export interface ExecCardProps {
  item: ExecCardItem;
  className?: string;
  onShowCommand?: () => void;
  onStopTask?: () => void;
  onRestartScript?: () => void;
  onRerunTask?: () => void;
  onDeleteTask?: () => void;
  onInputWait?: () => void;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  extraMenuItems?: (closeMenu: () => void) => React.ReactNode;
  children?: React.ReactNode;
}

function IconMoreVertical() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </svg>
  );
}

function IconCode() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function IconStop() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    </svg>
  );
}

function IconRestart() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="1 4 1 10 7 10" />
      <path d="M3.51 15a9 9 0 1 0 .49-4.95" />
    </svg>
  );
}

function IconRerun() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-.49-4.95" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function IconShell() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <path d="M21.038,4.9l-7.577-4.498C13.009,0.134,12.505,0,12,0c-0.505,0-1.009,0.134-1.462,0.403L2.961,4.9 C2.057,5.437,1.5,6.429,1.5,7.503v8.995c0,1.073,0.557,2.066,1.462,2.603l7.577,4.497C10.991,23.866,11.495,24,12,24 c0.505,0,1.009-0.134,1.461-0.402l7.577-4.497c0.904-0.537,1.462-1.529,1.462-2.603V7.503C22.5,6.429,21.943,5.437,21.038,4.9z M15.17,18.946l0.013,0.646c0.001,0.078-0.05,0.167-0.111,0.198l-0.383,0.22c-0.061,0.031-0.111-0.007-0.112-0.085L14.57,19.29 c-0.328,0.136-0.66,0.169-0.872,0.084c-0.04-0.016-0.057-0.075-0.041-0.142l0.139-0.584c0.011-0.046,0.036-0.092,0.069-0.121 c0.012-0.011,0.024-0.02,0.036-0.026c0.022-0.011,0.043-0.014,0.062-0.006c0.229,0.077,0.521,0.041,0.802-0.101 c0.357-0.181,0.596-0.545,0.592-0.907c-0.003-0.328-0.181-0.465-0.613-0.468c-0.55,0.001-1.064-0.107-1.072-0.917 c-0.007-0.667,0.34-1.361,0.889-1.8l-0.007-0.652c-0.001-0.08,0.048-0.168,0.111-0.2l0.37-0.236 c0.061-0.031,0.111,0.007,0.112,0.087l0.006,0.653c0.273-0.109,0.511-0.138,0.726-0.088c0.047,0.012,0.067,0.076,0.048,0.151 l-0.144,0.578c-0.011,0.044-0.036,0.088-0.065,0.116c-0.012,0.012-0.025,0.021-0.038,0.028c-0.019,0.01-0.038,0.013-0.057,0.009 c-0.098-0.022-0.332-0.073-0.699,0.113c-0.385,0.195-0.52,0.53-0.517,0.778c0.003,0.297,0.155,0.387,0.681,0.396 c0.7,0.012,1.003,0.318,1.01,1.023C16.105,17.747,15.736,18.491,15.17,18.946z M19.143,17.859c0,0.06-0.008,0.116-0.058,0.145 l-1.916,1.164c-0.05,0.029-0.09,0.004-0.09-0.056v-0.494c0-0.06,0.037-0.093,0.087-0.122l1.887-1.129 c0.05-0.029,0.09-0.004,0.09,0.056V17.859z M20.459,6.797l-7.168,4.427c-0.894,0.523-1.553,1.109-1.553,2.187v8.833 c0,0.645,0.26,1.063,0.66,1.184c-0.131,0.023-0.264,0.039-0.398,0.039c-0.42,0-0.833-0.114-1.197-0.33L3.226,18.64 c-0.741-0.44-1.201-1.261-1.201-2.142V7.503c0-0.881,0.46-1.702,1.201-2.142l7.577-4.498c0.363-0.216,0.777-0.33,1.197-0.33 c0.419,0,0.833,0.114,1.197,0.33l7.577,4.498c0.624,0.371,1.046,1.013,1.164,1.732C21.686,6.557,21.12,6.411,20.459,6.797z" />
    </svg>
  );
}

export const handleCardDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
  const selection = window.getSelection()?.toString();
  if (selection && selection.trim().length > 0) {
    return;
  }

  const target = e.target as HTMLElement;
  const isInteractive = target.closest(
    'button, a, input, select, textarea, [role="button"], ' +
    '.exec-card-actions, .task-menu-dropdown, ' +
    '.agent-exec-output, .user-message-card-content, ' +
    'pre, code'
  );

  if (isInteractive) {
    return;
  }

  e.currentTarget.scrollIntoView({ behavior: "smooth", block: "start" });
};

export default function ExecCard({
  item,
  className,
  onShowCommand,
  onStopTask,
  onRestartScript,
  onRerunTask,
  onDeleteTask,
  onInputWait,
  collapsible,
  defaultCollapsed,
  extraMenuItems,
  children,
}: ExecCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(!!defaultCollapsed);
  const userChangedCollapseRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { opensUpward, maxHeight } = useTaskMenuPlacement(menuOpen, menuRef, dropdownRef);

  useEffect(() => {
    if (!menuOpen) return;
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [menuOpen]);

  useEffect(() => {
    if (!collapsible && collapsed) setCollapsed(false);
  }, [collapsible, collapsed]);

  useEffect(() => {
    if (!collapsible || !defaultCollapsed || userChangedCollapseRef.current) return;
    setCollapsed(true);
  }, [collapsible, defaultCollapsed]);

  const isRunning = item.status === "running";
  const hasLog = !!item.messageId;
  const canStop = isRunning && (hasLog || item.type === "terminal") && !!onStopTask;

  let statusClass = "exec-card-running";
  if (!isRunning) {
    if (item.status === "done") statusClass = "exec-card-success";
    else if (item.status === "stopped") statusClass = "exec-card-stopped";
    else statusClass = "exec-card-error";
  }

  const hasMenuItems =
    !!extraMenuItems ||
    (!!item.command && !!onShowCommand) ||
    canStop ||
    (isRunning && item.type === "script" && !!onRestartScript) ||
    !!onRerunTask ||
    (!isRunning && !!onDeleteTask);

  return (
    <div
      className={`exec-card ${statusClass} ${collapsed ? "exec-card-collapsed" : ""} ${className || ""}`}
      onDoubleClick={handleCardDoubleClick}
    >
      <div className="exec-card-header">
        <div className="exec-card-icon">
          {isRunning && item.waitingForInput ? (
            <button
              type="button"
              className="exec-card-input-wait-icon"
              title="Open Terminal — script is waiting for input"
              aria-label="Open Terminal — script is waiting for input"
              onClick={onInputWait}
            >
              ⌨
            </button>
          ) : isRunning ? (
            <span className="exec-card-spinner" />
          ) : item.type === "command" || item.type === "terminal" ? (
            <IconTerminal />
          ) : item.type === "script" ? (
            <IconShell />
          ) : item.agentType === "claude" ? (
            <IconClaude />
          ) : item.agentType === "codex" ? (
            <IconCodex />
          ) : item.agentType === "opencode" ? (
            <IconOpencode />
          ) : item.agentType === "pi" ? (
            <IconPi />
          ) : (
            <IconAntigravity />
          )}
        </div>
        <div className="exec-card-info">
          <div className="exec-card-title">
            {item.type === "script" ? "Script" : item.type === "command" ? "Command" : item.type === "terminal" ? "Terminal" : "Agent"}: {item.title}
          </div>
          {item.model && (
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2, overflowWrap: "anywhere" }}>
              {item.model}{item.effort && ` · ${item.effort}`}
            </div>
          )}
          {item.subtitle && (
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
              {item.subtitle}
            </div>
          )}
          {!(item.type === "agent" && item.status === "done") && (
            <div className="exec-card-status">{item.statusText}</div>
          )}
        </div>
        {(collapsible || hasMenuItems) && (
          <div className="exec-card-actions">
            {collapsible && (
              <button
                className="task-menu-btn exec-card-collapse-btn"
                aria-expanded={!collapsed}
                onClick={(e) => {
                  e.stopPropagation();
                  userChangedCollapseRef.current = true;
                  const willExpand = collapsed;
                  setCollapsed((v) => !v);
                  if (willExpand) {
                    const cardEl = e.currentTarget.closest(".exec-card");
                    if (cardEl) {
                      requestAnimationFrame(() => {
                        cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
                      });
                    }
                  }
                }}
                title={collapsed ? "Expand card" : "Collapse card"}
              >
                <IconChevronDown className={collapsed ? "" : "exec-card-collapse-icon-open"} />
              </button>
            )}
            {hasMenuItems && (
              <div className="task-menu-container" ref={menuRef}>
                <button
                  className="task-menu-btn exec-card-menu-btn"
                  aria-expanded={menuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen(!menuOpen);
                  }}
                  title="More actions"
                >
                  <IconMoreVertical />
                </button>
                {menuOpen && (
                  <div
                    className={`task-menu-dropdown${opensUpward ? " task-menu-dropdown-upward" : ""}`}
                    ref={dropdownRef}
                    style={maxHeight ? { maxHeight } : undefined}
                  >
                    {extraMenuItems && extraMenuItems(() => setMenuOpen(false))}
                    {item.command && onShowCommand && (
                      <button
                        className="task-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onShowCommand();
                        }}
                      >
                        <IconCode />
                        <span>Show Command</span>
                      </button>
                    )}
                    {isRunning && item.type === "script" && onRestartScript && (
                      <button
                        className="task-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onRestartScript();
                        }}
                      >
                        <IconRestart />
                        <span>Restart</span>
                      </button>
                    )}
                    {onRerunTask && (
                      <button
                        className="task-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onRerunTask();
                        }}
                      >
                        <IconRerun />
                        <span>Rerun</span>
                      </button>
                    )}
                    {canStop && (
                      <button
                        className="task-menu-item danger"
                        onClick={() => {
                          setMenuOpen(false);
                          onStopTask();
                        }}
                      >
                        <IconStop />
                        <span>Stop Task</span>
                      </button>
                    )}
                    {!isRunning && onDeleteTask && (
                      <button
                        className="task-menu-item danger"
                        onClick={() => {
                          setMenuOpen(false);
                          onDeleteTask();
                        }}
                      >
                        <IconTrash />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {item.timestamp && (
        <div className="exec-card-time">{item.timestamp}</div>
      )}
      {!collapsed && children}
    </div>
  );
}
