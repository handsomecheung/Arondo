"use client";

import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import Link from "next/link";
import ScriptExecCard from "@/components/ScriptExecCard";
import AgentExecCard from "@/components/AgentExecCard";
import UserAgentCommandCard from "@/components/UserAgentCommandCard";
import UserMessageCard from "@/components/UserMessageCard";
import UserTodoMessageCard from "@/components/UserTodoMessageCard";
import QuotaSwitchHint from "@/components/QuotaSwitchHint";
import { ScheduleDateTimeInputs, defaultScheduleTime } from "@/components/ScheduleDateTimeInputs";
import AgentCommandArgumentsModal from "@/components/modals/AgentCommandArgumentsModal";
import type { Session, Runner, Message, Project, TodoTrigger } from "@/types/home";
import type { ExecCardInfo } from "@/lib/homeUtils";
import { formatTime, execCardInfoToItem, autoResizeTextarea, splitPathForMiddleTruncate } from "@/lib/homeUtils";
import {
  IconLogo, IconPlus, IconSend, IconCheck,
  IconPlay, IconTerminal, IconEdit, IconTrash,
  IconMoreVertical, IconFolder, IconChevronDown, IconFileSearch,
  IconClaude, IconAntigravity, IconCodex, IconOpencode, IconPi, IconClock,
  IconArchive, IconPin, IconPaperclip, IconX, IconCommit,
} from "@/components/Icons";
import { agentCommandAcceptsArguments, getTriggerWord, isAgentCommand } from "@/lib/agentCommands";
import type { AgentCommand } from "@/lib/agentCommands";
import { CHAT_INPUT_TIPS } from "@/lib/chatInputTips";
import { isOpencodeFreeModel, type AgentModelsConfig } from "@/lib/agentModels";
import { getEffectiveModel, getEffortChoices, getFamilyDefaultModel, isEffortAgent, modelFamilyOf } from "@/lib/model-effort";
import AgentDropdownMenu, { availableAgentItems } from "@/components/AgentDropdownMenu";
import SessionAgentSwitchMenu from "@/components/SessionAgentSwitchMenu";
import ModelDropdownMenu from "@/components/ModelDropdownMenu";

function MiddleTruncatePath({ path, className }: { path: string; className?: string }) {
  const { prefix, suffix } = splitPathForMiddleTruncate(path);
  return (
    <span className={`middle-truncate ${className || ""}`} title={path}>
      <span className="middle-truncate-prefix">{prefix}</span><span className="middle-truncate-suffix">{suffix}</span>
    </span>
  );
}

const CHAT_INPUT_TIP_INTERVAL_MS = 30000;

interface SessionViewProps {
  selectedSession: Session | null;
  selectedSessionId: string | null;
  isNewSession: boolean;
  isNewDraft: boolean;
  messages: Message[];
  execCards: Map<string, ExecCardInfo>;
  returnMsgIds: Set<string>;
  runners: Runner[];
  projects: Project[];
  runnerAgents: string[] | undefined;
  runnerId: string;
  agentType: string;
  freeModelsFirst: boolean;
  repoPath: string;
  prompt: string;
  isAgentRunning: boolean;
  isRunning: boolean;
  isArchived: boolean;
  onUnarchiveSession: () => void;
  isDraftSession: boolean;
  isDraftAutoSend: boolean;
  draftTrigger: "manual" | "codebaseReady" | "at";
  draftAt: number | null;
  sendScheduledAt: number | null;
  onSetSendScheduledAt: (v: number | null) => void;
  pendingSendTrigger: "manual" | "codebaseReady" | null;
  onSetPendingSendTrigger: (v: "manual" | "codebaseReady" | null) => void;
  canSubmit: boolean;
  isSessionPathMissing?: boolean;
  menuOpen: boolean;
  scriptSubMenuOpen: boolean;
  showCommandMenu: boolean;
  commandMenuIndex: number;
  scriptHistory: Record<string, number>;
  isCheckingGitChanges: boolean;
  hasGitChanges: boolean;
  isGitRepo: boolean;
  runnerDropdownOpen: boolean;
  agentDropdownOpen: boolean;
  modelDropdownOpen?: boolean;
  selectedModel?: string;
  agentModelsConfig?: AgentModelsConfig | null;
  menuRef: React.RefObject<HTMLDivElement | null>;
  runnerSelectRef: React.RefObject<HTMLDivElement | null>;
  agentSelectRef: React.RefObject<HTMLDivElement | null>;
  modelSelectRef?: React.RefObject<HTMLDivElement | null>;
  chatBottomRef: React.RefObject<HTMLDivElement | null>;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  renderMessageContent: (content: string) => React.ReactNode;
  getSendTooltip: () => string;
  isAgentAvailable: (cmd: string) => boolean;
  onSetMenuOpen: (v: boolean) => void;
  onSetScriptSubMenuOpen: (v: boolean) => void;
  onSetRunnerId: (id: string) => void;
  onSetRepoPath: (path: string) => void;
  onSetAgentType: (type: string) => void;
  onSetFreeModelsFirst: (v: boolean) => void;
  onSetIsNewDraft: (v: boolean) => void;
  onSetDraftTrigger: (v: "manual" | "codebaseReady" | "at") => void;
  onSetDraftAt: (v: number | null) => void;
  onSetRunnerDropdownOpen: (v: boolean) => void;
  onSetAgentDropdownOpen: (v: boolean) => void;
  onSetModelDropdownOpen?: (v: boolean) => void;
  onSetSelectedModel?: (model: string) => void;
  onSetFsCurrentPath: (path: string) => void;
  onSetFsModalOpen: (v: boolean) => void;
  onSetFsRunnerId: (id: string) => void;
  ws: WebSocket | null;
  onViewLog: (msgId: string) => void;
  onShowCommand: (cmd: string) => void;
  onShowPrompt: (prompt: string) => void;
  onStopExecCard: (msgId: string) => void;
  onRestartScriptCard: (msgId: string, scriptName: string) => void;
  onRerunCard: (cardInfo: ExecCardInfo, options?: { useSessionAgent?: boolean }) => void;
  onDeleteScriptCard?: (msgId: string) => void;
  onSubmit: () => void;
  onSendMessage?: (text: string) => void;
  onArchiveSession: (id: string) => void;
  onTogglePinSession: (id: string, pinned: boolean) => void;
  onSendDraftNow: () => void;
  onToggleDraftTrigger: () => void;
  onCancelTodo: (messageId: string) => void;
  onSendTodoNow: (messageId: string) => void;
  onChangeTodoTrigger: (messageId: string, trigger: TodoTrigger) => void;
  onPromptChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onRunScript: (name: string, promptText?: string) => void;
  onDeleteSession: (id: string) => void;
  onOpenShellModal: () => void;
  onOpenFileBrowser: () => void;
  onShowDiff: () => void;
  onShowCommits: () => void;
  onOpenFilePath: (path: string) => void;
  onOpenRenameModal: () => void;
  onGoToProject: () => void;
  onNewSession: () => void;
  agentCommands: AgentCommand[];
  onNewSessionCommand: (name?: string) => void;
  onRenameSessionCommand: (name: string) => void;
  onExecuteAgentCommand: (promptText: string) => void;
  onSelectScriptCommand: (promptText: string) => void;
  onTriggerRunFileSelector: () => void;
  onSwitchAgent: (agentType: string, model?: string) => void;
  pendingFiles: File[];
  onSelectFiles: (files: File[]) => void;
  onRemovePendingFile: (index: number) => void;
}

export default function SessionView({
  selectedSession,
  selectedSessionId,
  isNewSession,
  isNewDraft,
  messages,
  execCards,
  returnMsgIds,
  runners,
  projects,
  runnerId,
  agentType,
  freeModelsFirst,
  runnerAgents,
  repoPath,
  prompt,
  isAgentRunning,
  isRunning,
  isArchived,
  onUnarchiveSession,
  isDraftSession,
  isDraftAutoSend,
  draftTrigger,
  draftAt,
  sendScheduledAt,
  onSetSendScheduledAt,
  pendingSendTrigger,
  onSetPendingSendTrigger,
  canSubmit,
  isSessionPathMissing = false,
  menuOpen,
  scriptSubMenuOpen,
  showCommandMenu,
  commandMenuIndex,
  scriptHistory,
  isCheckingGitChanges,
  hasGitChanges,
  isGitRepo,
  runnerDropdownOpen,
  agentDropdownOpen,
  modelDropdownOpen = false,
  selectedModel = "",
  agentModelsConfig,
  menuRef,
  runnerSelectRef,
  agentSelectRef,
  modelSelectRef,
  chatBottomRef,
  textareaRef,
  renderMessageContent,
  getSendTooltip,
  isAgentAvailable,
  onSetMenuOpen,
  onSetScriptSubMenuOpen,
  onSetRunnerId,
  onSetRepoPath,
  onSetAgentType,
  onSetFreeModelsFirst,
  onSetIsNewDraft,
  onSetDraftTrigger,
  onSetDraftAt,
  onSetRunnerDropdownOpen,
  onSetAgentDropdownOpen,
  onSetModelDropdownOpen,
  onSetSelectedModel,
  onSetFsCurrentPath,
  onSetFsModalOpen,
  onSetFsRunnerId,
  ws,
  onViewLog,
  onShowCommand,
  onShowPrompt,
  onStopExecCard,
  onRestartScriptCard,
  onRerunCard,
  onDeleteScriptCard,
  onSubmit,
  onSendMessage,
  onArchiveSession,
  onTogglePinSession,
  onSendDraftNow,
  onToggleDraftTrigger,
  onCancelTodo,
  onSendTodoNow,
  onChangeTodoTrigger,
  onPromptChange,
  onKeyDown,
  onRunScript,
  onDeleteSession,
  onOpenShellModal,
  onOpenFileBrowser,
  onShowDiff,
  onShowCommits,
  onOpenFilePath,
  onOpenRenameModal,
  onGoToProject,
  agentCommands,
  onNewSession,
  onNewSessionCommand,
  onRenameSessionCommand,
  onExecuteAgentCommand,
  onSelectScriptCommand,
  onTriggerRunFileSelector,
  onSwitchAgent,
  pendingFiles,
  onSelectFiles,
  onRemovePendingFile,
}: SessionViewProps) {
  const activeRunnerId = selectedSession ? selectedSession.runnerId : runnerId;
  const activeRunner = runners.find((r) => r.id === activeRunnerId) ?? null;
  const isRunnerOffline = !activeRunner || !activeRunner.connected;
  const hasConnectedRunners = runners.some((runner) => runner.connected);
  const runnerConnectionAdvice = "Connect a Runner to select an agent and send messages.";
  const hasAvailableAgents = hasConnectedRunners && availableAgentItems(isAgentAvailable).length > 0;
  const agentInstallAdvice = hasConnectedRunners
    ? "Install an Agent CLI on this Runner to select an agent."
    : runnerConnectionAdvice;
  const isPathMissing = Boolean(isSessionPathMissing && !isNewSession && !isNewDraft);
  const sessionProjectExists = selectedSession?.projectId
    ? projects.some((p) => p.id === selectedSession.projectId)
    : true;
  const isNoPathSession = Boolean(selectedSession?.noProject);
  const isOnceSession = Boolean(selectedSession?.once);
  const hasPendingTodo = messages.some(
    (message) => message.type === "user-todo" && message.todoStatus === "pending",
  );

  const topHistoryCommands = useMemo(() => {
    return Object.entries(scriptHistory)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([command]) => command);
  }, [scriptHistory]);

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const handleUploadChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) onSelectFiles(files);
    e.target.value = "";
  };

  const [isDragging, setIsDragging] = useState(false);
  const [commandAwaitingArguments, setCommandAwaitingArguments] = useState<AgentCommand | null>(null);
  const dragCounterRef = useRef(0);

  const runAgentCommand = (command: AgentCommand) => {
    const trigger = `/${getTriggerWord(command)}`;
    if (agentCommandAcceptsArguments(command)) {
      setCommandAwaitingArguments(command);
      return;
    }
    onExecuteAgentCommand(trigger);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isRunnerOffline || !hasAvailableAgents || isArchived || isPathMissing) return;
    if (e.dataTransfer.types && Array.from(e.dataTransfer.types).includes("Files")) {
      dragCounterRef.current += 1;
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isRunnerOffline || !hasAvailableAgents || isArchived || isPathMissing) return;
    if (e.dataTransfer.types && Array.from(e.dataTransfer.types).includes("Files")) {
      e.dataTransfer.dropEffect = "copy";
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isRunnerOffline || !hasAvailableAgents || isArchived || isPathMissing) return;
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    if (isRunnerOffline || !hasAvailableAgents || isArchived || isPathMissing) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      onSelectFiles(files);
    }
  };

  const [agentSwitchOpen, setAgentSwitchOpen] = useState(false);
  const [agentSwitchMenuPos, setAgentSwitchMenuPos] = useState<{ top: number; left: number } | null>(null);
  const agentSwitchRef = useRef<HTMLDivElement>(null);
  const scriptSubMenuRef = useRef<HTMLDivElement>(null);
  const [scriptSubMenuShift, setScriptSubMenuShift] = useState(0);
  const commandSubMenuRef = useRef<HTMLDivElement>(null);
  const [commandSubMenuOpen, setCommandSubMenuOpen] = useState(false);
  const [commandSubMenuShift, setCommandSubMenuShift] = useState(0);
  const [projectDropdownOpen, setProjectDropdownOpen] = useState(false);
  const projectSelectRef = useRef<HTMLDivElement>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState<"closed" | "menu" | "schedule">("closed");
  const attachMenuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!scriptSubMenuOpen || !scriptSubMenuRef.current) {
      setScriptSubMenuShift(0);
      return;
    }
    const rect = scriptSubMenuRef.current.getBoundingClientRect();
    const overflow = 8 - rect.left;
    setScriptSubMenuShift(overflow > 0 ? overflow : 0);
  }, [scriptSubMenuOpen]);

  useLayoutEffect(() => {
    if (!commandSubMenuOpen || !commandSubMenuRef.current) {
      setCommandSubMenuShift(0);
      return;
    }
    const rect = commandSubMenuRef.current.getBoundingClientRect();
    const overflow = 8 - rect.left;
    setCommandSubMenuShift(overflow > 0 ? overflow : 0);
  }, [commandSubMenuOpen]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (agentSwitchRef.current && !agentSwitchRef.current.contains(e.target as Node)) {
        setAgentSwitchOpen(false);
      }
      if (projectSelectRef.current && !projectSelectRef.current.contains(e.target as Node)) {
        setProjectDropdownOpen(false);
      }
    };
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, []);

  // The attach menu swaps its own content on click (menu -> schedule panel),
  // which unmounts the clicked node before a "click" listener on document
  // would see it — contains() then wrongly reports "outside" and closes the
  // menu right after it opens. "mousedown" fires before that re-render, so
  // it still finds the node attached.
  useEffect(() => {
    const handleMouseDownOutside = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen("closed");
      }
    };
    document.addEventListener("mousedown", handleMouseDownOutside);
    return () => document.removeEventListener("mousedown", handleMouseDownOutside);
  }, []);

  const showComposer = !!selectedSession || isNewSession || isNewDraft;
  const selectedFamily = modelFamilyOf(agentType, selectedModel);
  const effectiveModel = getEffectiveModel(agentType, selectedModel, agentModelsConfig);
  const activeAgentType = isNewSession || isNewDraft ? agentType : selectedSession?.agentType;
  const opencodeInstalled = (activeRunner?.agents ?? runnerAgents)?.includes("opencode") ?? false;
  const effortChoices = isEffortAgent(agentType) && effectiveModel
    ? getEffortChoices(agentType, effectiveModel, agentModelsConfig)
    : [];
  const [chatInputTipIndex, setChatInputTipIndex] = useState(0);
  const visibleChatInputTips = CHAT_INPUT_TIPS.filter(
    (tip) => !tip.existingSessionOnly || (!isNewSession && !!selectedSessionId),
  );

  useEffect(() => {
    setChatInputTipIndex(0);
  }, [isNewSession, selectedSessionId]);

  useEffect(() => {
    if (visibleChatInputTips.length < 2) return;
    const intervalId = window.setInterval(() => {
      setChatInputTipIndex((index) => (index + 1) % visibleChatInputTips.length);
    }, CHAT_INPUT_TIP_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [visibleChatInputTips.length]);

  const rotatingChatInputTip = visibleChatInputTips[
    chatInputTipIndex % visibleChatInputTips.length
  ]?.text ?? "Describe what you want the agent to build or fix in this project…";

  const chatInputPlaceholder = isArchived
    ? "This session is archived. Unarchive it to send messages."
    : isOnceSession
    ? "This is a single-use session. Chat is disabled."
    : !hasConnectedRunners
    ? runnerConnectionAdvice
    : isRunnerOffline
    ? "Runner is offline. Chat is disabled."
    : !hasAvailableAgents
    ? "Install an Agent CLI on this Runner to send messages."
    : isPathMissing
    ? "Path does not exist on runner. Chat is disabled."
    : isDraftSession
      ? "This session has a pending Todo message — type to queue another, or hit Send to dispatch it now."
      : isNewDraft
        ? "Describe the TODO message to send later."
        : isAgentRunning
          ? "Agent is working… your message will be queued until it finishes"
          : rotatingChatInputTip;

  const chatInputValue = prompt;
  const [collapseViewedAt, setCollapseViewedAt] = useState<string | false | null>(null);

  // Resize to fit the placeholder whenever it changes while the input is empty,
  // so the box previews how much room a longer message will need.
  useLayoutEffect(() => {
    if (chatInputValue) return;
    if (textareaRef.current) autoResizeTextarea(textareaRef.current);
  }, [chatInputPlaceholder, chatInputValue, textareaRef]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (
      !(isNewSession || isNewDraft) ||
      !textarea ||
      document.activeElement !== textarea
    ) return;

    textarea.scrollIntoView({ block: "nearest" });
  }, [chatInputValue, isNewDraft, isNewSession, textareaRef]);

  function agentTypeLabel(type: string): string {
    if (type === "antigravity") return "Antigravity CLI";
    if (type === "claude") return "Claude Code";
    if (type === "codex") return "Codex";
    if (type === "opencode") return "OpenCode";
    if (type === "pi") return "Pi";
    if (type === "auto") return "Auto";
    return type;
  }

  useEffect(() => {
    setCollapseViewedAt(null);
  }, [selectedSessionId]);

  useEffect(() => {
    if (!selectedSessionId || !selectedSession || collapseViewedAt !== null) return;
    setCollapseViewedAt(selectedSession.lastViewedAt ?? false);
  }, [selectedSessionId, selectedSession, collapseViewedAt]);

  const latestCompletedExecCardId = [...messages].reverse().find((message) => {
    const cardInfo = execCards.get(message.id);
    return !!cardInfo?.returnMsg;
  })?.id;

  const latestAgentRunId = [...messages].reverse().find((message) => {
    const cardInfo = execCards.get(message.id);
    return !!cardInfo && !cardInfo.isScript;
  })?.id;

  function shouldDefaultCollapseExecCard(cardInfo: ExecCardInfo, cardStatus: string): boolean {
    if (typeof collapseViewedAt !== "string") return false;
    if (!cardInfo.returnMsg) return false;
    if (cardStatus === "running" || cardStatus === "error") return false;
    if (cardInfo.runMsg.id === latestCompletedExecCardId) return false;

    const viewedAt = new Date(collapseViewedAt).getTime();
    const cardCreatedAt = new Date(cardInfo.runMsg.createdAt).getTime();
    if (!Number.isFinite(viewedAt) || !Number.isFinite(cardCreatedAt)) return false;

    return cardCreatedAt <= viewedAt;
  }

  return (
    <>
      {selectedSession && (
        <div
          className="task-info-bar"
          style={{
            gap: 12,
            flexWrap: "wrap",
            padding: "10px 16px",
            minHeight: "56px",
          }}
        >
          <span
            className={`task-status-badge ${hasPendingTodo ? "todo" : selectedSession.status}`}
            style={
              !hasPendingTodo && (selectedSession.status === "running" || selectedSession.status === "script-running")
                ? {
                    padding: "4px",
                    width: "24px",
                    height: "24px",
                    borderRadius: "50%",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }
                : undefined
            }
            title={
              hasPendingTodo
                ? "TODO message pending"
                : selectedSession.status === "script-running"
                ? "Script running…"
                : selectedSession.status === "needs_attention"
                ? "Needs attention"
                : selectedSession.status === "error"
                ? "Error"
                : "Agent working…"
            }
          >
            {!hasPendingTodo && (selectedSession.status === "running" || selectedSession.status === "script-running") ? (
              <span className="agent-pulse">
                {(() => {
                  if (selectedSession.status === "script-running") {
                    return <IconTerminal size={16} strokeWidth={2.5} />;
                  }
                  const runningAgentMsg = [...messages].reverse().find(
                    (m) => m.role === "system" && m.type === "agent-run"
                  );
                  let activeAgentType =
                    runningAgentMsg?.resolvedAgentType ||
                    selectedSession.agentType ||
                    "antigravity";
                  if (activeAgentType === "auto") {
                    activeAgentType = "antigravity";
                  }

                  if (activeAgentType === "claude") {
                    return <IconClaude />;
                  } else if (activeAgentType === "codex") {
                    return <IconCodex />;
                  } else if (activeAgentType === "opencode") {
                    return <IconOpencode />;
                  } else if (activeAgentType === "pi") {
                    return <IconPi />;
                  } else {
                    return <IconAntigravity />;
                  }
                })()}
              </span>
            ) : (
              hasPendingTodo
                ? "TODO"
                : selectedSession.status === "needs_attention"
                ? "attention"
                : selectedSession.status
            )}
          </span>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 2,
              flex: 1,
              minWidth: 0,
            }}
          >
            <span
              className="task-info-prompt"
              style={{
                fontWeight: 500,
                color: "var(--text-primary)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {selectedSession.name || "Untitled"}
            </span>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                color: "var(--text-secondary)",
                fontFamily: "monospace",
                minWidth: 0,
              }}
            >
              {isOnceSession ? (
                <span
                  title="This single-use session runs in an isolated temporary workspace and only accepts a single prompt"
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 1 }}
                >
                  Single-use Workspace
                </span>
              ) : isNoPathSession ? (
                <span
                  title="This session runs in a dedicated temporary directory without a project path"
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 1 }}
                >
                  Standalone Workspace
                </span>
              ) : (
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 1 }}>
                  Project:{" "}
                  {selectedSession.repoPath
                    ? (selectedSession.repoPath.split("/").pop() || selectedSession.repoPath)
                    : "None"}
                  {isPathMissing && (
                    <span style={{ color: "var(--error, #ef4444)", marginLeft: 6, fontSize: 11, fontWeight: 500 }}>
                      (Path not found)
                    </span>
                  )}
                </span>
              )}
              <div ref={agentSwitchRef} style={{ position: "relative", flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={(e) => {
                    if (isArchived || !hasAvailableAgents) return;
                    if (agentSwitchOpen) {
                      setAgentSwitchOpen(false);
                      return;
                    }
                    const rect = e.currentTarget.getBoundingClientRect();
                    const menuWidth = Math.min(260, window.innerWidth - 32);
                    setAgentSwitchMenuPos({
                      top: rect.bottom + 4,
                      left: Math.min(Math.max(8, rect.right - menuWidth), window.innerWidth - menuWidth - 8),
                    });
                    setAgentSwitchOpen(true);
                  }}
                  disabled={isArchived || !hasAvailableAgents}
                  aria-describedby={!hasAvailableAgents ? "session-agent-install-advice" : undefined}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 2,
                    background: "none",
                    border: "none",
                    padding: "1px 4px",
                    borderRadius: 4,
                    fontSize: 11,
                    fontFamily: "monospace",
                    color: "var(--text-secondary)",
                    cursor: isArchived || !hasAvailableAgents ? "not-allowed" : "pointer",
                    opacity: isArchived || !hasAvailableAgents ? 0.5 : 1,
                    whiteSpace: "nowrap",
                  }}
                  title={hasAvailableAgents ? "Switch agent" : agentInstallAdvice}
                >
                  ({agentTypeLabel(selectedSession.agentType)})
                  <span
                    style={{
                      display: "inline-flex",
                      transition: "transform 0.2s ease",
                      transform: agentSwitchOpen ? "rotate(180deg)" : "rotate(0deg)",
                    }}
                  >
                    <IconChevronDown className="" />
                  </span>
                </button>
                {hasAvailableAgents && agentSwitchOpen && agentSwitchMenuPos && (
                  <SessionAgentSwitchMenu
                    runnerId={selectedSession.runnerId}
                    agentType={selectedSession.agentType}
                    selectedModel={selectedSession.model}
                    config={agentModelsConfig}
                    isAgentAvailable={isAgentAvailable}
                    onSelect={(value, model) => {
                      setAgentSwitchOpen(false);
                      onSwitchAgent(value, model);
                    }}
                    position={agentSwitchMenuPos}
                  />
                )}
              </div>
            </div>
            {!hasAvailableAgents && <p id="session-agent-install-advice" className="agent-install-advice">{agentInstallAdvice}</p>}
          </div>

          <div
            ref={menuRef}
            style={{
              display: "flex",
              alignItems: "center",
              position: "relative",
            }}
          >
            <button
              className="menu-trigger-btn"
              onClick={() => onSetMenuOpen(!menuOpen)}
              id="session-menu-btn"
              title="Session Menu"
            >
              <IconMoreVertical />
            </button>

            {menuOpen && isArchived && (
              <div className="session-dropdown-menu">
                <button
                  className="menu-item"
                  disabled={!sessionProjectExists}
                  onClick={() => {
                    if (!sessionProjectExists) return;
                    onUnarchiveSession();
                    onSetMenuOpen(false);
                  }}
                  id="menu-unarchive-session"
                  title={
                    sessionProjectExists
                      ? undefined
                      : "The project this session belongs to no longer exists"
                  }
                >
                  <IconArchive /> Unarchive
                </button>

                <button
                  className="menu-item delete"
                  onClick={() => {
                    onDeleteSession(selectedSessionId!);
                    onSetMenuOpen(false);
                  }}
                  id="menu-delete-session"
                >
                  <IconTrash /> Delete
                </button>
              </div>
            )}

            {menuOpen && !isArchived && (
              <div className="session-dropdown-menu">
                {!isGitRepo ? (
                  <button
                    className="menu-item"
                    disabled={true}
                    id="menu-show-diff"
                    title="Not a git repository"
                  >
                    🔍 Show Changes
                  </button>
                ) : isCheckingGitChanges || !hasGitChanges ? (
                  <button
                    className="menu-item"
                    disabled={true}
                    id="menu-show-diff"
                    title={
                      isCheckingGitChanges
                        ? "Checking git changes..."
                        : "No changes detected in git repository"
                    }
                  >
                    🔍 {isCheckingGitChanges ? "Show Changes" : "No Changes"}
                  </button>
                ) : (
                  <button
                    className="menu-item"
                    onClick={() => {
                      onSetMenuOpen(false);
                      onShowDiff();
                    }}
                    id="menu-show-diff"
                  >
                    🔍 Show Changes
                  </button>
                )}

                {isGitRepo && (
                  <button
                    className="menu-item"
                    onClick={() => {
                      onSetMenuOpen(false);
                      onShowCommits();
                    }}
                    id="menu-show-commits"
                  >
                    <IconCommit /> Show Commits
                  </button>
                )}

                {selectedSession?.projectId && (
                  <div
                    className="menu-item-with-sub"
                    onMouseEnter={() => onSetScriptSubMenuOpen(true)}
                    onMouseLeave={() => onSetScriptSubMenuOpen(false)}
                  >
                    <button
                      className="menu-item"
                      id="menu-run-script"
                    >
                      <IconPlay /> Run Script
                      <span className="menu-item-arrow">›</span>
                    </button>
                    {scriptSubMenuOpen && (
                      <div
                        className="script-submenu"
                        ref={scriptSubMenuRef}
                        style={scriptSubMenuShift > 0 ? { transform: `translateX(${scriptSubMenuShift}px)` } : undefined}
                      >
                        {topHistoryCommands.map((command) => (
                          <button
                            key={`history-${command}`}
                            className="menu-item"
                            onClick={() => {
                              onRunScript(command, "!" + command);
                              onSetMenuOpen(false);
                              onSetScriptSubMenuOpen(false);
                            }}
                            id={`menu-run-history-${command.replace(/\s+/g, "-")}`}
                            title={command}
                          >
                            <span className="menu-item-label">{command}</span>
                          </button>
                        ))}
                        <button
                          className="menu-item"
                          id="menu-run-script-select"
                          onClick={() => {
                            onSetMenuOpen(false);
                            onSetScriptSubMenuOpen(false);
                            onTriggerRunFileSelector();
                          }}
                        >
                          <IconFolder /> Select…
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div
                  className="menu-item-with-sub"
                  onMouseEnter={() => setCommandSubMenuOpen(true)}
                  onMouseLeave={() => setCommandSubMenuOpen(false)}
                >
                  <button
                    className="menu-item"
                    id="menu-run-command"
                  >
                    <IconPlay /> Run Command
                    <span className="menu-item-arrow">›</span>
                  </button>
                  {commandSubMenuOpen && (
                    <div
                      className="command-submenu"
                      ref={commandSubMenuRef}
                      style={commandSubMenuShift > 0 ? { transform: `translateX(${commandSubMenuShift}px)` } : undefined}
                    >
                      {agentCommands.map((command) => {
                        const trigger = `/${getTriggerWord(command)}`;
                        return (
                          <button
                            key={command.command}
                            className="menu-item"
                            onClick={() => {
                              onSetMenuOpen(false);
                              setCommandSubMenuOpen(false);
                              runAgentCommand(command);
                            }}
                            id={`menu-run-command-${command.command.replace(/\s+/g, "-")}`}
                            title={command.menuDescription}
                          >
                            {command.menuLabel ?? trigger}
                          </button>
                        );
                      })}
                      {selectedSession?.projectId && (
                        <button
                          type="button"
                          className="menu-item command-submenu-manage"
                          id="menu-manage-project-commands"
                          disabled={isPathMissing || !sessionProjectExists}
                          onClick={() => {
                            if (isPathMissing || !sessionProjectExists) return;
                            onSetMenuOpen(false);
                            setCommandSubMenuOpen(false);
                            onGoToProject();
                          }}
                          title={
                            isPathMissing || !sessionProjectExists
                              ? "Path does not exist on runner"
                              : undefined
                          }
                        >
                          ⚙ Edit Project Commands
                        </button>
                      )}
                      <Link
                        href="/admin/settings"
                        className="menu-item command-submenu-manage"
                        id="menu-manage-commands"
                        onClick={() => {
                          onSetMenuOpen(false);
                          setCommandSubMenuOpen(false);
                        }}
                      >
                        ⚙ Edit Global Commands
                      </Link>
                    </div>
                  )}
                </div>

                <button
                  className="menu-item"
                  disabled={selectedSession ? !runners.some((r) => r.id === selectedSession.runnerId && r.connected) : true}
                  onClick={() => {
                    onOpenFileBrowser();
                    onSetMenuOpen(false);
                  }}
                  title={
                    selectedSession && !runners.some((r) => r.id === selectedSession.runnerId && r.connected)
                      ? "Runner is offline"
                      : undefined
                  }
                  id="menu-file-browser"
                >
                  <IconFileSearch /> File Browser
                </button>

                <button
                  className="menu-item"
                  disabled={selectedSession ? !runners.some((r) => r.id === selectedSession.runnerId && r.connected) : true}
                  onClick={() => {
                    onOpenShellModal();
                    onSetMenuOpen(false);
                  }}
                  title={
                    selectedSession && !runners.some((r) => r.id === selectedSession.runnerId && r.connected)
                      ? "Runner is offline"
                      : undefined
                  }
                  id="menu-open-terminal"
                >
                  <IconTerminal /> Open Terminal
                </button>

                {selectedSession.projectId && (
                  <button
                    className="menu-item"
                    disabled={isPathMissing || !sessionProjectExists}
                    onClick={() => {
                      if (isPathMissing || !sessionProjectExists) return;
                      onGoToProject();
                      onSetMenuOpen(false);
                    }}
                    title={
                      isPathMissing || !sessionProjectExists
                        ? "Path does not exist on runner"
                        : undefined
                    }
                    id="menu-go-to-project"
                  >
                    <IconFolder /> Go to Project
                  </button>
                )}

                {isDraftSession && (
                  <button
                    className="menu-item"
                    onClick={() => {
                      onToggleDraftTrigger();
                      onSetMenuOpen(false);
                    }}
                    id="menu-toggle-draft-trigger"
                  >
                    <IconClock size={14} strokeWidth={2} />
                    {isDraftAutoSend ? "Switch to Manual Send" : "Switch to Auto Send"}
                  </button>
                )}

                <button
                  className="menu-item"
                  onClick={() => {
                    onTogglePinSession(selectedSessionId!, !selectedSession.pinnedAt);
                    onSetMenuOpen(false);
                  }}
                  id="menu-pin-session"
                >
                  <IconPin /> {selectedSession.pinnedAt ? "Unpin" : "Pin"}
                </button>

                <button
                  className="menu-item"
                  onClick={() => {
                    onOpenRenameModal();
                    onSetMenuOpen(false);
                  }}
                  id="menu-rename-session"
                >
                  <IconEdit /> Rename
                </button>

                <button
                  className="menu-item"
                  onClick={() => {
                    onArchiveSession(selectedSessionId!);
                    onSetMenuOpen(false);
                  }}
                  disabled={isRunning}
                  title={
                    isRunning
                      ? "Cannot archive a running session"
                      : undefined
                  }
                  id="menu-archive-session"
                >
                  <IconArchive /> Archive
                </button>

                <button
                  className="menu-item delete"
                  onClick={() => {
                    onDeleteSession(selectedSessionId!);
                    onSetMenuOpen(false);
                  }}
                  disabled={isRunning}
                  title={
                    isRunning
                      ? "Cannot delete a running session"
                      : undefined
                  }
                  id="menu-delete-session"
                >
                  <IconTrash /> Delete
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="chat-area" id="chat-area">
        {!selectedSession && !isNewSession && !isNewDraft && (
          <div className="welcome-screen">
            <div className="welcome-icon">
              <IconLogo />
            </div>
            <h1 className="welcome-title">Welcome to Arondo</h1>
            <p className="welcome-desc">
              Delegate coding tasks to AI agents, run tests, build and
              deploy projects, and ship software from anywhere — no laptop
              required.
            </p>
            <button
              className="new-task-btn"
              onClick={onNewSession}
              style={{ padding: "8px 16px", fontSize: 13 }}
            >
              <IconPlus /> Create your session
            </button>
          </div>
        )}

        {(() => {
          const visibleMessages = messages.filter((m) => !m.deleted);
          return (
            <>
              {(selectedSession || isNewSession || isNewDraft) &&
                visibleMessages.length === 0 &&
                !isRunning && (
                  <div className="welcome-screen">
                    <p style={{ color: "var(--text-muted)", fontSize: 13 }}>
                      {isNewDraft
                        ? "This TODO message is saved now and sent according to the selected mode."
                        : isNewSession
                          ? "Describe what you want the agent to do…"
                          : "No messages yet."}
                    </p>
                  </div>
                )}

              {visibleMessages.map((msg) => {
                if (returnMsgIds.has(msg.id)) return null;

                const cardInfo = execCards.get(msg.id);
                if (cardInfo) {
                  const cardItem = execCardInfoToItem(cardInfo);
                  const isCardRunning = cardItem.status === "running";
                  const isCardFailed = cardItem.status === "error";
                  const isCardStopped = cardItem.status === "stopped";
                  const sharedProps = {
                    item: cardItem,
                    collapsible: !isCardRunning,
                    defaultCollapsed: shouldDefaultCollapseExecCard(cardInfo, cardItem.status),
                    onShowCommand: cardInfo.command ? () => onShowCommand(cardInfo.command) : undefined,
                    onStopTask: isCardRunning ? () => onStopExecCard(cardInfo.runMsg.id) : undefined,
                    onRerunTask: cardInfo.isScript
                      ? !isCardRunning ? () => onRerunCard(cardInfo) : undefined
                      : (isCardFailed || isCardStopped) ? () => onRerunCard(cardInfo) : undefined,
                  };
                  if (cardInfo.isScript) {
                    return (
                      <ScriptExecCard
                        key={msg.id}
                        {...sharedProps}
                        onViewLog={() => onViewLog(msg.id)}
                        onAnalyze={onSendMessage}
                        onRestartScript={isCardRunning ? () => onRestartScriptCard(cardInfo.runMsg.id, cardInfo.commandLabel) : undefined}
                        onDeleteTask={!isCardRunning && onDeleteScriptCard ? () => onDeleteScriptCard(cardInfo.runMsg.id) : undefined}
                        sessionId={selectedSessionId!}
                        ws={ws}
                      />
                    );
                  }
                  const showManualFreeModelHint =
                    cardInfo.runMsg.id === latestAgentRunId &&
                    !hasPendingTodo &&
                    cardInfo.returnMsg?.failureKind === "quota_exhausted" &&
                    cardInfo.runMsg.resolvedAgentType === "opencode" &&
                    !cardInfo.runMsg.usedFreeModelsFirst &&
                    isOpencodeFreeModel(cardInfo.runMsg.resolvedModel, agentModelsConfig?.opencode);
                  const failedModel = cardInfo.runMsg.resolvedModel || "";
                  const manualSwitchedAway = !!selectedSession && (
                    selectedSession.agentType !== "opencode" ||
                    (selectedSession.model || "") !== failedModel
                  );
                  return (
                    <AgentExecCard
                      key={msg.id}
                      {...sharedProps}
                      sessionId={selectedSessionId!}
                      ws={ws}
                      repoPath={selectedSession?.repoPath}
                      runnerId={selectedSession?.runnerId}
                      onShowPrompt={cardInfo.prompt ? () => onShowPrompt(cardInfo.prompt!) : undefined}
                      onOpenFilePath={onOpenFilePath}
                      quotaHint={showManualFreeModelHint && selectedSession ? (
                        <QuotaSwitchHint
                          message={manualSwitchedAway
                            ? selectedSession.agentType === "auto"
                              ? "OpenCode free model quota is exhausted. Auto will select an available agent when you retry or send a message."
                              : `OpenCode free model quota is exhausted. This session will now use ${agentTypeLabel(selectedSession.agentType)}${selectedSession.model ? ` (${selectedSession.model})` : ""}.`
                            : "OpenCode free model daily quota is exhausted. Switch to another agent or model."}
                          onRetry={manualSwitchedAway ? () => onRerunCard(cardInfo, { useSessionAgent: true }) : undefined}
                          agentSwitch={hasAvailableAgents ? {
                            runnerId: selectedSession.runnerId,
                            agentType: selectedSession.agentType,
                            selectedModel: selectedSession.model,
                            config: agentModelsConfig,
                            isAgentAvailable,
                            onSelect: onSwitchAgent,
                          } : undefined}
                        />
                      ) : undefined}
                    />
                  );
                }

                if (msg.type === "user-todo") {
                  return (
                    <UserTodoMessageCard
                      key={msg.id}
                      content={msg.content}
                      timestamp={formatTime(msg.createdAt)}
                      trigger={msg.todoTrigger}
                      status={msg.todoStatus}
                      isFollowup={visibleMessages.length > 0 && visibleMessages[0].id !== msg.id}
                      renderContent={renderMessageContent}
                      onCancel={() => onCancelTodo(msg.id)}
                      onSendNow={() => onSendTodoNow(msg.id)}
                      onChangeTrigger={(trigger) => onChangeTodoTrigger(msg.id, trigger)}
                      userName={msg.userName}
                      userColor={msg.userColor}
                      agentSwitch={selectedSession && hasAvailableAgents ? {
                        runnerId: selectedSession.runnerId,
                        agentType: selectedSession.agentType,
                        selectedModel: selectedSession.model,
                        config: agentModelsConfig,
                        isAgentAvailable,
                        onSelect: onSwitchAgent,
                      } : undefined}
                    />
                  );
                }

          if (msg.role === "user" && isAgentCommand(msg.content, agentCommands)) {
            const cmdWord = msg.content.trim().split(/\s+/)[0];
            return (
              <UserAgentCommandCard
                key={msg.id}
                title={cmdWord}
                statusText="Sent"
                timestamp={formatTime(msg.createdAt)}
                userName={msg.userName}
                userColor={msg.userColor}
              />
            );
          }

          if (msg.role === "user") {
            return (
              <UserMessageCard
                key={msg.id}
                content={msg.content}
                timestamp={formatTime(msg.createdAt)}
                renderContent={renderMessageContent}
                userName={msg.userName}
                userColor={msg.userColor}
                sessionId={selectedSessionId || msg.sessionId}
                files={msg.files}
              />
            );
          }

          return (
            <div key={msg.id} className={`message ${msg.role}`}>
              <div className="message-avatar">
                {msg.role === "agent" ? "AI" : "⚙"}
              </div>
              <div>
                <div className="message-bubble">
                  {renderMessageContent(msg.content)}
                </div>
                <div className="message-time">
                  {formatTime(msg.createdAt)}
                </div>
              </div>
            </div>
          );
        })}
            </>
          );
        })()}

        <div ref={chatBottomRef} />
      </div>

      {showComposer && (
      <div
        className={`input-area${isNewSession || isNewDraft ? " new-session-input-area" : ""}${runnerDropdownOpen || projectDropdownOpen || agentDropdownOpen || modelDropdownOpen || attachMenuOpen !== "closed" ? " has-open-popup" : ""}${isDragging ? " drag-over" : ""}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {isDragging && (
          <div className="input-area-drop-overlay">
            <IconPaperclip size={18} />
            <span>Drop files to attach</span>
          </div>
        )}
        {(isNewSession || isNewDraft) && (
          <div className="input-meta">
            <div className="input-meta-row runner-meta-row">
              <span className="input-label input-meta-row-label">Runner:</span>
              <div
                className="custom-dropdown-container new-session-dropdown-container"
                ref={runnerSelectRef}
              >
                <button
                  type="button"
                  className="custom-dropdown-trigger"
                  onClick={() =>
                    !isRunning && hasConnectedRunners && onSetRunnerDropdownOpen(!runnerDropdownOpen)
                  }
                  disabled={isRunning || !hasConnectedRunners}
                  aria-describedby={!hasConnectedRunners ? "runner-connection-advice" : undefined}
                  style={{
                    ...((isNewSession || isNewDraft) && !runnerId
                      ? { borderColor: "var(--error)" }
                      : {}),
                  }}
                  id="runner-select-trigger"
                >
                  <span>
                    {!hasConnectedRunners
                      ? "No runners available"
                      : runners.find((r) => r.id === runnerId)
                        ? `${runners.find((r) => r.id === runnerId)?.name} (${runners.find((r) => r.id === runnerId)?.hostname})`
                        : "Select Runner"}
                  </span>
                  <IconChevronDown
                    className={`arrow-icon ${runnerDropdownOpen ? "open" : ""}`}
                  />
                </button>
                {hasConnectedRunners && runnerDropdownOpen && (
                  <div className="custom-dropdown-menu new-session-dropdown-menu">
                    {runners
                      .filter((r) => r.connected)
                      .map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className={`custom-dropdown-item ${r.id === runnerId ? "active" : ""}`}
                          onClick={() => {
                            if (r.id !== runnerId) {
                              onSetRunnerId(r.id);
                              onSetRepoPath("");
                            }
                            onSetRunnerDropdownOpen(false);
                          }}
                        >
                          {r.name} ({r.hostname})
                        </button>
                      ))}
                  </div>
                )}
              </div>
            </div>

            {!hasConnectedRunners && <p id="runner-connection-advice" className="agent-install-advice new-session-agent-install-advice">{runnerConnectionAdvice}</p>}

            <div className="input-meta-row project-meta-row">
              <span className="input-label input-meta-row-label">Project:</span>
              <div
                className="custom-dropdown-container new-session-dropdown-container"
                ref={projectSelectRef}
              >
                <button
                  type="button"
                  className="custom-dropdown-trigger"
                  onClick={() =>
                    !isRunning && runnerId && setProjectDropdownOpen(!projectDropdownOpen)
                  }
                  disabled={isRunning || !runnerId}
                  id="project-select-trigger"
                >
                  <div className="project-trigger-label">
                    {(() => {
                      const runnerProjects = projects.filter((p) => p.runnerId === runnerId);
                      const matched = runnerProjects.find((p) => p.repoPath === repoPath);
                      const currentPath = matched?.repoPath || (repoPath.trim() ? repoPath : "");
                      if (currentPath) {
                        const folder = currentPath.split("/").filter(Boolean).pop() || currentPath;
                        return (
                          <>
                            <span className="project-trigger-name">{folder}</span>
                            <span className="project-trigger-path" title={currentPath}>
                              <MiddleTruncatePath path={currentPath} />
                            </span>
                          </>
                        );
                      }
                      return (
                        <span className="project-trigger-name">
                          {runnerId ? "No Project" : "Select runner first"}
                        </span>
                      );
                    })()}
                  </div>
                  <IconChevronDown
                    className={`arrow-icon ${projectDropdownOpen ? "open" : ""}`}
                  />
                </button>
                {projectDropdownOpen && (
                  <div className="custom-dropdown-menu new-session-dropdown-menu">
                    <button
                      type="button"
                      className={`custom-dropdown-item project-dropdown-item ${!repoPath ? "active" : ""}`}
                      onClick={() => {
                        onSetRepoPath("");
                        setProjectDropdownOpen(false);
                      }}
                    >
                      <div className="project-dropdown-item-content">
                        <span className="project-dropdown-item-name">No Project</span>
                        <span className="project-dropdown-item-path">
                          Run in dedicated temporary directory
                        </span>
                      </div>
                    </button>
                    {projects.filter((p) => p.runnerId === runnerId).length === 0 ? (
                      <div className="custom-dropdown-item disabled">
                        No projects on this runner
                      </div>
                    ) : (
                      projects
                        .filter((p) => p.runnerId === runnerId)
                        .map((p) => {
                          const folder = p.repoPath.split("/").filter(Boolean).pop() || p.repoPath;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              className={`custom-dropdown-item project-dropdown-item ${p.repoPath === repoPath ? "active" : ""}`}
                              onClick={() => {
                                onSetRepoPath(p.repoPath);
                                setProjectDropdownOpen(false);
                              }}
                              title={p.repoPath}
                            >
                              <div className="project-dropdown-item-content">
                                <span className="project-dropdown-item-name">
                                  {folder}
                                </span>
                                <span className="project-dropdown-item-path" title={p.repoPath}>
                                  <MiddleTruncatePath path={p.repoPath} />
                                </span>
                              </div>
                            </button>
                          );
                        })
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="browse-btn"
                onClick={() => {
                  if (!runnerId) return;
                  const startingPath = repoPath.trim() || "/";
                  onSetFsRunnerId(runnerId);
                  onSetFsCurrentPath(startingPath);
                  onSetFsModalOpen(true);
                }}
                disabled={isRunning || !runnerId}
                title={
                  repoPath ? `Selected: ${repoPath}` : "Browse Directory"
                }
                id="browse-repo-btn"
              >
                <IconFolder />
              </button>
            </div>

            <p className="project-optional-hint">Choose a Project only when the agent needs to modify local code.</p>

            <div className="input-meta-row agent-meta-row">
              <span className="input-label input-meta-row-label">Agent:</span>
              <div
                className="custom-dropdown-container new-session-dropdown-container"
                ref={agentSelectRef}
              >
                <button
                  type="button"
                  className="custom-dropdown-trigger"
                  onClick={() =>
                    onSetAgentDropdownOpen(hasAvailableAgents && !agentDropdownOpen)
                  }
                  style={{
                    ...((isNewSession || isNewDraft) && !agentType
                      ? { borderColor: "var(--error)" }
                      : {}),
                  }}
                  disabled={!hasAvailableAgents}
                  aria-describedby={!hasConnectedRunners ? "runner-connection-advice" : !hasAvailableAgents ? "agent-install-advice" : undefined}
                  id="agent-select-trigger"
                >
                  <span>{hasAvailableAgents ? agentTypeLabel(agentType) : "No agents available"}</span>
                  <IconChevronDown
                    className={`arrow-icon ${agentDropdownOpen ? "open" : ""}`}
                  />
                </button>
                {hasAvailableAgents && agentDropdownOpen && (
                  <AgentDropdownMenu
                    runnerId={runnerId}
                    agentType={agentType}
                    isAgentAvailable={isAgentAvailable}
                    onSelect={(agent) => {
                      onSetAgentType(agent);
                      onSetAgentDropdownOpen(false);
                    }}
                  />
                )}
              </div>
            </div>

            {hasConnectedRunners && !hasAvailableAgents && <p id="agent-install-advice" className="agent-install-advice new-session-agent-install-advice">{agentInstallAdvice}</p>}

            {(agentType === "antigravity" || agentType === "codex" || agentType === "claude" || (agentType === "opencode" && !freeModelsFirst) || agentType === "pi") && (
              <div className="input-meta-row model-meta-row">
                <span className="input-label input-meta-row-label">Model:</span>
                <div
                  className="custom-dropdown-container new-session-dropdown-container"
                  ref={modelSelectRef}
                >
                  <button
                    type="button"
                    className="custom-dropdown-trigger"
                    onClick={() =>
                      onSetModelDropdownOpen?.(!modelDropdownOpen)
                    }
                    id="model-select-trigger"
                  >
                    <span>{selectedFamily || "Default"}</span>
                    <IconChevronDown
                      className={`arrow-icon ${modelDropdownOpen ? "open" : ""}`}
                    />
                  </button>
                  {modelDropdownOpen && (
                    <ModelDropdownMenu
                      runnerId={runnerId}
                      agentType={agentType}
                      selectedModel={selectedFamily}
                      config={agentModelsConfig}
                      byFamily
                      onSelect={(family) => {
                        onSetSelectedModel?.(getFamilyDefaultModel(agentType, family, agentModelsConfig));
                        onSetModelDropdownOpen?.(false);
                      }}
                    />
                  )}
                </div>
              </div>
            )}

            {effortChoices.length > 1 && (
              <div className="input-meta-row effort-meta-row">
                <span className="input-label input-meta-row-label">Effort:</span>
                <div className="sidebar-mode-toggle effort-toggle" role="tablist" aria-label="Thinking effort">
                  {effortChoices.map((choice) => (
                    <button
                      key={choice.model}
                      type="button"
                      role="tab"
                      aria-selected={effectiveModel === choice.model}
                      className={`sidebar-mode-tab${effectiveModel === choice.model ? " active" : ""}`}
                      onClick={() => onSetSelectedModel?.(choice.model)}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label className="todo-message-switch" htmlFor="todo-message-toggle">
              <span>TODO Message</span>
              <input
                id="todo-message-toggle"
                type="checkbox"
                checked={isNewDraft}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  onSetIsNewDraft(enabled);
                  if (enabled) {
                    onSetDraftTrigger("codebaseReady");
                    onSetDraftAt(null);
                  }
                }}
              />
              <span className="todo-message-switch-track" aria-hidden="true" />
            </label>

            {isNewDraft && (
              <>
                <div className="sidebar-mode-toggle draft-send-toggle" role="tablist" aria-label="Send mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draftTrigger === "codebaseReady"}
                    className={`sidebar-mode-tab${draftTrigger === "codebaseReady" ? " active" : ""}`}
                    onClick={() => onSetDraftTrigger("codebaseReady")}
                    id="draft-trigger-auto"
                  >
                    When Clean
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draftTrigger === "manual"}
                    className={`sidebar-mode-tab${draftTrigger === "manual" ? " active" : ""}`}
                    onClick={() => onSetDraftTrigger("manual")}
                    id="draft-trigger-manual"
                  >
                    Manual
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draftTrigger === "at"}
                    className={`sidebar-mode-tab${draftTrigger === "at" ? " active" : ""}`}
                    onClick={() => {
                      onSetDraftTrigger("at");
                      if (!draftAt) onSetDraftAt(defaultScheduleTime());
                    }}
                    id="draft-trigger-at"
                  >
                    Scheduled
                  </button>
                </div>
                {draftTrigger === "at" ? (
                  <ScheduleDateTimeInputs value={draftAt} onChange={onSetDraftAt} />
                ) : (
                  <div className="draft-trigger-hint">
                    {draftTrigger === "codebaseReady"
                      ? "Sends automatically once no agent is running and the codebase is clean."
                      : "Saved as a draft — send it yourself whenever you're ready."}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {(isNewSession || isNewDraft) && opencodeInstalled && (activeAgentType === "auto" || activeAgentType === "opencode") && (
          <label
            className="todo-message-switch free-models-first-switch"
            htmlFor="free-models-first-toggle"
            title="Prefer OpenCode's free models. Falls back to normal selection when OpenCode is not installed or has no eligible free models."
          >
            <span>Free First</span>
            <input
              id="free-models-first-toggle"
              type="checkbox"
              checked={freeModelsFirst}
              onChange={(e) => onSetFreeModelsFirst(e.target.checked)}
            />
            <span className="todo-message-switch-track" aria-hidden="true" />
          </label>
        )}

        {showCommandMenu && prompt.startsWith("!") && (() => {
          const trimmedPrompt = prompt.trim();
          const visibleHistoryCommands = topHistoryCommands.filter((command) => {
            const trigger = "!" + command;
            return trigger.startsWith(trimmedPrompt) || trimmedPrompt.startsWith(trigger);
          });
          return (
            <div className="command-menu">
              {visibleHistoryCommands.map((command, idx) => {
                const trigger = "!" + command;
                const isActive = trimmedPrompt === trigger;
                return (
                  <button
                    key={`history-${command}`}
                    className={`command-menu-item${commandMenuIndex === idx ? " highlighted" : ""}${isActive ? " active" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onSelectScriptCommand("!" + command);
                    }}
                  >
                    <span className="command-menu-name">{command}</span>
                  </button>
                );
              })}
              <button
                className="command-menu-item"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onTriggerRunFileSelector();
                }}
              >
                <span className="command-menu-name"><IconFolder /> Select…</span>
              </button>
            </div>
          );
        })()}

        {showCommandMenu && !prompt.startsWith("!") && (() => {
          let menuItemIndex = 0;
          // Session-only commands are hidden on the New Session page.
          const hasExistingSession = !isNewSession && !!selectedSessionId;
          const newVisible = hasExistingSession && (("/new").startsWith(prompt.trim()) || prompt.trim().startsWith("/new"));
          const newItemIndex = newVisible ? menuItemIndex++ : -1;
          const deleteVisible = hasExistingSession && (("/delete").startsWith(prompt.trim()) || prompt.trim().startsWith("/delete"));
          const deleteItemIndex = deleteVisible ? menuItemIndex++ : -1;
          const renameVisible = hasExistingSession && (("/rename").startsWith(prompt.trim()) || prompt.trim().startsWith("/rename"));
          const renameItemIndex = renameVisible ? menuItemIndex++ : -1;
          const renameName = prompt.trim().slice("/rename".length).trim();
          return (
            <div className="command-menu">
              <Link
                href="/admin/settings"
                className="command-menu-item"
                onMouseDown={(e) => e.preventDefault()}
              >
                <span className="command-menu-name">⚙ Edit Commands</span>
              </Link>
              {newVisible ? (
                <button
                  className={`command-menu-item${commandMenuIndex === newItemIndex ? " highlighted" : ""}${prompt.trim().startsWith("/new") ? " active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    const rest = prompt.trim().slice(4).trim();
                    onNewSessionCommand(rest || undefined);
                  }}
                >
                  <span className="command-menu-name">/new [name]</span>
                  <span className="command-menu-desc">Open a new session with the same project &amp; agent</span>
                </button>
              ) : null}
              {deleteVisible ? (
                <button
                  className={`command-menu-item${commandMenuIndex === deleteItemIndex ? " highlighted" : ""}${prompt.trim() === "/delete" ? " active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (selectedSessionId) onDeleteSession(selectedSessionId);
                  }}
                >
                  <span className="command-menu-name">/delete</span>
                  <span className="command-menu-desc">Delete the current session</span>
                </button>
              ) : null}
              {renameVisible ? (
                <button
                  className={`command-menu-item${commandMenuIndex === renameItemIndex ? " highlighted" : ""}${prompt.trim().startsWith("/rename") ? " active" : ""}`}
                  disabled={!renameName}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (renameName) onRenameSessionCommand(renameName);
                  }}
                >
                  <span className="command-menu-name">/rename &lt;name&gt;</span>
                  <span className="command-menu-desc">Rename the current session</span>
                </button>
              ) : null}
              {agentCommands.map((cmd, idx) => {
                const trigger = getTriggerWord(cmd);
                const slashTrigger = "/" + trigger;
                const afterSlash = prompt.trim().slice(1);
                const isBrowsingTrigger = slashTrigger.startsWith(prompt.trim());
                const matchesEntry = cmd.matcher ? new RegExp(cmd.matcher).test(afterSlash) : afterSlash === trigger;
                const triggerVisible = isBrowsingTrigger || matchesEntry;
                if (!triggerVisible) return null;
                const itemIndex = menuItemIndex++;
                const isActive = cmd.matcher
                  ? new RegExp(cmd.matcher).test(afterSlash)
                  : afterSlash === trigger;
                return (
                  <button
                    key={idx}
                    className={`command-menu-item${commandMenuIndex === itemIndex ? " highlighted" : ""}${isActive ? " active" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      const effectivePrompt = isActive ? prompt.trim() : slashTrigger;
                      onExecuteAgentCommand(effectivePrompt);
                    }}
                  >
                    <span className="command-menu-name">{cmd.menuLabel ?? slashTrigger}</span>
                    <span className="command-menu-desc">{cmd.menuDescription ?? ""}</span>
                  </button>
                );
              })}
            </div>
          );
        })()}

        {(pendingFiles.length > 0 || sendScheduledAt || pendingSendTrigger) && (
          <div className="pending-files-list">
            {sendScheduledAt && (
              <div className="pending-file-chip scheduled-send-chip">
                <IconClock size={13} />
                <span className="pending-file-name">Scheduled for {new Date(sendScheduledAt).toLocaleString()}</span>
                <button
                  className="pending-file-remove"
                  onClick={() => onSetSendScheduledAt(null)}
                  title="Cancel scheduled send"
                  type="button"
                >
                  <IconX />
                </button>
              </div>
            )}
            {pendingSendTrigger && (
              <div className="pending-file-chip scheduled-send-chip">
                <IconClock size={13} />
                <span className="pending-file-name">
                  {pendingSendTrigger === "manual"
                    ? "Will be queued — send manually later"
                    : "Will send once the codebase is clean"}
                </span>
                <button
                  className="pending-file-remove"
                  onClick={() => onSetPendingSendTrigger(null)}
                  title="Cancel"
                  type="button"
                >
                  <IconX />
                </button>
              </div>
            )}
            {pendingFiles.map((file, i) => (
              <div key={i} className="pending-file-chip">
                <IconPaperclip size={13} />
                <span className="pending-file-name" title={file.name}>{file.name}</span>
                <button
                  className="pending-file-remove"
                  onClick={() => onRemovePendingFile(i)}
                  title="Remove attachment"
                  type="button"
                >
                  <IconX />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="input-row">
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={handleUploadChange}
          />
          <textarea
            ref={textareaRef}
            className="chat-input"
            placeholder={chatInputPlaceholder}
            value={chatInputValue}
            onChange={onPromptChange}
            onKeyDown={onKeyDown}
            disabled={isRunnerOffline || !hasAvailableAgents || isArchived || isPathMissing || isOnceSession}
            readOnly={isArchived}
            rows={1}
            id="chat-input"
          />
          <div className="input-actions-col">
            <div className="attach-menu-container" ref={attachMenuRef}>
              <button
                className="upload-btn"
                onClick={() => setAttachMenuOpen((v) => (v === "closed" ? "menu" : "closed"))}
                disabled={isRunnerOffline || !hasAvailableAgents || isArchived || isPathMissing || isOnceSession}
                title="Attach a file or schedule this message"
                type="button"
              >
                <IconPlus />
              </button>
              {attachMenuOpen === "menu" && (
                <div className="attach-menu-popup">
                  <button
                    type="button"
                    className="attach-menu-item"
                    onClick={() => {
                      setAttachMenuOpen("closed");
                      uploadInputRef.current?.click();
                    }}
                  >
                    <IconPaperclip />
                    <span>Upload File</span>
                  </button>
                  <button
                    type="button"
                    className="attach-menu-item"
                    onClick={() => {
                      setAttachMenuOpen("schedule");
                      onSetPendingSendTrigger(null);
                      if (!sendScheduledAt) onSetSendScheduledAt(defaultScheduleTime());
                    }}
                  >
                    <IconClock />
                    <span>Schedule Send</span>
                  </button>
                  <button
                    type="button"
                    className="attach-menu-item"
                    onClick={() => {
                      setAttachMenuOpen("closed");
                      onSetSendScheduledAt(null);
                      onSetPendingSendTrigger("manual");
                    }}
                  >
                    <IconClock />
                    <span>Send Later</span>
                  </button>
                  <button
                    type="button"
                    className="attach-menu-item"
                    onClick={() => {
                      setAttachMenuOpen("closed");
                      onSetSendScheduledAt(null);
                      onSetPendingSendTrigger("codebaseReady");
                    }}
                  >
                    <IconClock />
                    <span>Send When Clean</span>
                  </button>
                </div>
              )}
              {attachMenuOpen === "schedule" && (
                <div className="attach-menu-popup attach-schedule-panel">
                  <ScheduleDateTimeInputs value={sendScheduledAt} onChange={onSetSendScheduledAt} />
                  <div className="attach-schedule-panel-actions">
                    <button type="button" onClick={() => setAttachMenuOpen("menu")}>Back</button>
                    <button
                      type="button"
                      className="primary"
                      disabled={!sendScheduledAt}
                      onClick={() => setAttachMenuOpen("closed")}
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
            <button
              className="send-btn"
              onClick={isDraftSession && !prompt.trim() ? onSendDraftNow : onSubmit}
              disabled={!canSubmit}
              title={getSendTooltip()}
              id="send-btn"
              suppressHydrationWarning
            >
              {isNewSession && !prompt.trim() ? (
                <IconCheck />
              ) : (
                <IconSend />
              )}
            </button>
          </div>
        </div>
      </div>
      )}
      {commandAwaitingArguments && (
        <AgentCommandArgumentsModal
          command={commandAwaitingArguments}
          onClose={() => setCommandAwaitingArguments(null)}
          onSubmit={(argumentsText) => {
            const trigger = `/${getTriggerWord(commandAwaitingArguments)}`;
            setCommandAwaitingArguments(null);
            onExecuteAgentCommand(argumentsText ? `${trigger} ${argumentsText}` : trigger);
          }}
        />
      )}
    </>
  );
}
