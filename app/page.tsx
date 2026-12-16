"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import type { Session, Project, Runner, Message, TaskItem } from "@/types/home";
import { AGENT_COMMANDS } from "@/lib/agentCommands";
import type { AgentCommand } from "@/lib/agentCommands";
import { IconTaskQueue, IconLogo, IconMenu, IconRefresh } from "@/components/Icons";
import AppSidebar from "@/components/AppSidebar";
import TodoMessagesButton from "@/components/TodoMessagesButton";
import ProjectPanel from "@/components/ProjectPanel";
import SessionView from "@/components/SessionView";
import { availableAgentItems } from "@/components/AgentDropdownMenu";
import GenView from "@/components/GenView";
import FilePickerModal from "@/components/modals/FilePickerModal";
import LogConsoleModal from "@/components/modals/LogConsoleModal";
import ShellTerminalModal from "@/components/modals/ShellTerminalModal";
import FileBrowserModal from "@/components/modals/FileBrowserModal";
import DiffModal from "@/components/modals/DiffModal";
import CommitsModal from "@/components/modals/CommitsModal";
import CommandModal from "@/components/modals/CommandModal";
import ProjectScriptCommandModal from "@/components/modals/ProjectScriptCommandModal";
import ToastNotification from "@/components/modals/ToastNotification";
import ApiErrorModal from "@/components/modals/ApiErrorModal";
import MessageCompletenessModal from "@/components/modals/MessageCompletenessModal";
import ProjectNotReadyModal from "@/components/modals/ProjectNotReadyModal";
import RenameSessionDialog from "@/components/modals/RenameSessionDialog";
import ConfirmDialog from "@/components/modals/ConfirmDialog";
import InfoDialog from "@/components/modals/InfoDialog";
import {
  readUrlState, sortSessionsForSidebar,
  parseExecCommand, resolveRepoFilePath, isUnviewedCompletion,
  DRAFT_STORAGE_PREFIX,
} from "@/lib/homeUtils";
import { safeDecodeURIComponent } from "@/lib/remarkFileLinks";
import type { ExecCardInfo } from "@/lib/homeUtils";
import { useFileSystem } from "@/lib/hooks/useFileSystem";
import { useGitHub } from "@/lib/hooks/useGitHub";
import { useWebSocket } from "@/lib/hooks/useWebSocket";
import type { AgentModelsConfig } from "@/lib/agentModels";
import { useScripts } from "@/lib/hooks/useScripts";
import { useInitialLoad } from "@/lib/hooks/useInitialLoad";
import { useSessionSubmit } from "@/lib/hooks/useSessionSubmit";

function renderMessageContent(content: string) {
  if (
    content.startsWith("❌ Error:") ||
    content.startsWith("❌ Internal error:")
  ) {
    const isInternal = content.startsWith("❌ Internal error:");
    const prefix = isInternal ? "❌ Internal error:" : "❌ Error:";
    const errorDetail = content.substring(prefix.length).trim();

    return (
      <details className="error-details">
        <summary className="error-summary">
          {prefix}{" "}
          <span className="click-to-expand">(Click to show details)</span>
        </summary>
        <pre className="error-body">{errorDetail}</pre>
      </details>
    );
  }
  return content;
}

export default function HomePage() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  const [sessions, setSessions] = useState<Session[]>([]);
  const sortedSessions = useMemo(() => sortSessionsForSidebar(sessions), [sessions]);
  const unviewedCompletionCount = useMemo(
    () => sessions.filter(isUnviewedCompletion).length,
    [sessions],
  );
  const initUrl = useMemo(() => readUrlState(), []);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    initUrl.session,
  );
  const [genView, setGenView] = useState<boolean>(Boolean(initUrl.gen));
  const [genLogTarget, setGenLogTarget] = useState<{
    sessionId: string;
    messageId: string;
    isRunning: boolean;
  } | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [prompt, setPrompt] = useState("");
  const [showCommandMenu, setShowCommandMenu] = useState(false);
  const [repoPath, setRepoPath] = useState("");
  const [agentType, setAgentType] = useState("auto");
  const [costFirst, setCostFirst] = useState(false);
  const [runnerId, setRunnerId] = useState("");
  const [runners, setRunners] = useState<Runner[]>([]);
  const [isNewSession, setIsNewSession] = useState(false);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [draftTrigger, setDraftTrigger] = useState<"manual" | "codebaseReady" | "at">("codebaseReady");
  const [draftAt, setDraftAt] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [archivedView, setArchivedView] = useState(false);
  const [archivedSessions, setArchivedSessions] = useState<Session[]>([]);
  const [hasArchived, setHasArchived] = useState<boolean>(false);
  const [pendingArchive, setPendingArchive] = useState<{
    id: string;
    session: Session;
    name: string;
    wasSelected: boolean;
  } | null>(null);
  const pendingArchiveRef = useRef<{
    id: string;
    session: Session;
    wasSelected: boolean;
    timerId: NodeJS.Timeout;
  } | null>(null);

  // Custom dropdown states & refs
  const [runnerDropdownOpen, setRunnerDropdownOpen] = useState(false);
  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [agentModelsConfig, setAgentModelsConfig] = useState<AgentModelsConfig | null>(null);
  const runnerSelectRef = useRef<HTMLDivElement>(null);
  const agentSelectRef = useRef<HTMLDivElement>(null);
  const modelSelectRef = useRef<HTMLDivElement>(null);

  // Task Queue states
  const [taskQueue, setTaskQueue] = useState<TaskItem[]>([]);
  const menuRef = useRef<HTMLDivElement>(null);

  // Project panel menu state
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const projectMenuRef = useRef<HTMLDivElement>(null);

  // Project states
  const [projects, setProjects] = useState<Project[]>([]);
  const [isSessionPathMissing, setIsSessionPathMissing] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    initUrl.project,
  );
  const [previousSessionId, setPreviousSessionId] = useState<string | null>(null);
  const sortedProjectsByRecentSession = useMemo(() => {
    const latestSessionCreatedAt = (projectId: string): number => {
      const times = sessions
        .filter((s) => s.projectId === projectId)
        .map((s) => new Date(s.createdAt).getTime());
      return times.length > 0 ? Math.max(...times) : 0;
    };
    return [...projects].sort(
      (a, b) => latestSessionCreatedAt(b.id) - latestSessionCreatedAt(a.id),
    );
  }, [projects, sessions]);

  const projectRunningScripts = useMemo(() => {
    if (!selectedProjectId) return [];
    return taskQueue.filter(
      (t) =>
        t.projectId === selectedProjectId &&
        (!t.sessionId || t.sessionId === "") &&
        t.type === "script" &&
        t.status === "running",
    );
  }, [taskQueue, selectedProjectId]);

  const [toast, setToast] = useState<{
    message: string;
    type: "success" | "info" | "error";
  } | null>(null);
  const [apiError, setApiError] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    message: string;
    onConfirm: () => void;
    title?: string;
    confirmLabel?: string;
    danger?: boolean;
  } | null>(null);
  const [renameModal, setRenameModal] = useState<{
    sessionId: string;
    currentName: string;
  } | null>(null);
  const [renameInput, setRenameInput] = useState("");
  const [infoDialog, setInfoDialog] = useState<{
    title: string;
    body: React.ReactNode;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  const [agentCommands, setAgentCommands] = useState<AgentCommand[]>(AGENT_COMMANDS);
  const [projectAgentCommands, setProjectAgentCommands] = useState<AgentCommand[]>([]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [scriptSubMenuOpen, setScriptSubMenuOpen] = useState(false);

  const [, setSessionLog] = useState("");
  const [activeLogMsgId, setActiveLogMsgId] = useState<string | null>(null);
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [commandModalText, setCommandModalText] = useState<string | null>(null);
  const [projectScriptCommandOpen, setProjectScriptCommandOpen] = useState(false);
  const [projectScriptCommand, setProjectScriptCommand] = useState("");
  const [isRunningProjectScript, setIsRunningProjectScript] = useState(false);
  const [promptModalText, setPromptModalText] = useState<string | null>(null);
  const [shellModalOpen, setShellModalOpen] = useState(false);
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  const [fileBrowserTargetPath, setFileBrowserTargetPath] = useState<string | undefined>(undefined);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [commitsModalOpen, setCommitsModalOpen] = useState(false);
  const [selectedCommitForDiff, setSelectedCommitForDiff] = useState<string | null>(null);

  const activeLogMsgIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeLogMsgIdRef.current = activeLogMsgId;
  }, [activeLogMsgId]);

  const chatBottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [sendScheduledAt, setSendScheduledAt] = useState<number | null>(null);
  const [pendingSendTrigger, setPendingSendTrigger] = useState<"manual" | "codebaseReady" | null>(null);

  const [viewportStyles, setViewportStyles] = useState<React.CSSProperties>({});

  const {
    fsModalOpen, setFsModalOpen,
    setFsRunnerId,
    fsCurrentPath, setFsCurrentPath,
    fsDirectories, fsParentPath, fsLoading, createDirectory: createProjectDirectory,
  } = useFileSystem(runnerId);

  const {
    fsModalOpen: chatFsModalOpen, setFsModalOpen: setChatFsModalOpen,
    openModal: openChatFsModal,
    fsCurrentPath: chatFsCurrentPath, setFsCurrentPath: setChatFsCurrentPath,
    fsEntries: chatFsEntries, fsParentPath: chatFsParentPath, fsLoading: chatFsLoading,
  } = useFileSystem(runnerId);
  const [chatFsMode, setChatFsMode] = useState<"insert" | "run" | "project-run">("insert");

  const { isCheckingGitChanges, hasGitChanges, isGitRepo } = useGitHub({
    selectedSessionId,
    menuOpen,
  });

  const {
    isCheckingGitChanges: isCheckingProjectGitChanges,
    hasGitChanges: hasProjectGitChanges,
    isGitRepo: isProjectGitRepo,
  } = useGitHub({
    selectedSessionId: null,
    selectedProjectId,
    menuOpen: projectMenuOpen,
  });

  const { connected, wsInstance } = useWebSocket({
    selectedSessionId,
    setSessions,
    setMessages,
    setTaskQueue,
    setSelectedSessionId,
    setSessionLog,
    setActiveLogMsgId,
    setLogModalOpen,
  });

  const selectedSession =
    sessions.find((s) => s.id === selectedSessionId) ??
    archivedSessions.find((s) => s.id === selectedSessionId) ??
    null;
  const selectedProjectForModals = projects.find((p) => p.id === selectedProjectId) ?? null;
  const isArchivedSession = !sessions.some((s) => s.id === selectedSessionId)
    && archivedSessions.some((s) => s.id === selectedSessionId);
  const isRunning =
    selectedSession?.status === "running" ||
    selectedSession?.status === "script-running";
  const isAgentRunning = taskQueue.some(
    (t) => t.sessionId === selectedSessionId && t.type === "agent",
  );

  const selectedRunner = runners.find((r) => r.id === runnerId) ?? null;
  const runnerAgents = selectedRunner?.agents;
  const isAgentAvailable = (agentCmd: string): boolean => {
    if (!selectedRunner) return false;
    if (!runnerAgents) return true;
    return runnerAgents.includes(agentCmd);
  };
  const hasAvailableAgents = runners.some((runner) => runner.connected) && availableAgentItems(isAgentAvailable).length > 0;

  const {
    scriptHistory,
    handleRunScript,
    loadScriptHistory,
  } = useScripts({
    selectedSessionId,
    selectedProjectId,
    selectedSessionProjectId: ((isNewSession || isNewDraft) ? projects.find((p) => p.runnerId === runnerId && p.repoPath === repoPath)?.id : undefined) || selectedSession?.projectId,
    setApiError,
    setTaskQueue,
    setMenuOpen,
    setScriptSubMenuOpen,
  });

  const currentAgentCommandProjectId = useMemo(() => {
    if (selectedProjectId) return selectedProjectId;
    if (isNewSession || isNewDraft) {
      return projects.find((p) => p.runnerId === runnerId && p.repoPath === repoPath)?.id ?? null;
    }
    if (selectedSession?.projectId) return selectedSession.projectId;
    return null;
  }, [isNewDraft, isNewSession, projects, repoPath, runnerId, selectedProjectId, selectedSession?.projectId]);

  const loadAgentCommands = useCallback(() => {
    const url = currentAgentCommandProjectId
      ? `/api/projects/${currentAgentCommandProjectId}/agent-commands`
      : "/api/agent-commands";
    fetch(url)
      .then((r) => r.json())
      .then((data: AgentCommand[]) => {
        if (Array.isArray(data)) setAgentCommands(data);
      })
      .catch(console.error);
  }, [currentAgentCommandProjectId]);

  const loadProjectAgentCommands = useCallback(() => {
    if (!selectedProjectId) {
      setProjectAgentCommands([]);
      return;
    }
    fetch(`/api/projects/${selectedProjectId}/agent-commands?source=custom`)
      .then((r) => r.json())
      .then((data: AgentCommand[]) => {
        if (Array.isArray(data)) setProjectAgentCommands(data);
      })
      .catch(console.error);
  }, [selectedProjectId]);

  useEffect(() => {
    loadAgentCommands();
  }, [loadAgentCommands]);

  useEffect(() => {
    loadProjectAgentCommands();
  }, [loadProjectAgentCommands]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;

    const handleResize = () => {
      const vv = window.visualViewport;
      if (vv) {
        if (window.innerWidth < 768) {
          setViewportStyles({
            height: `${vv.height}px`,
            top: `${vv.offsetTop}px`,
            position: "fixed",
            left: 0,
            right: 0,
          });
        } else {
          setViewportStyles({});
        }

        if (vv.height < window.innerHeight - 100) {
          setTimeout(() => {
            chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
          }, 150);
        }
      }
    };

    const vv = window.visualViewport;
    vv.addEventListener("resize", handleResize);
    vv.addEventListener("scroll", handleResize);
    window.addEventListener("resize", handleResize);

    handleResize();

    return () => {
      vv.removeEventListener("resize", handleResize);
      vv.removeEventListener("scroll", handleResize);
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  const lastPushedUrlRef = useRef(
    typeof window !== "undefined" ? window.location.pathname : "/",
  );
  useEffect(() => {
    let url = "/";
    if (genView) url = "/gen";
    else if (selectedProjectId) url = `/project/${selectedProjectId}`;
    else if (selectedSessionId) url = `/session/${selectedSessionId}`;
    if (url !== lastPushedUrlRef.current) {
      window.history.pushState(null, "", url + window.location.search);
      lastPushedUrlRef.current = url;
    }
  }, [selectedSessionId, selectedProjectId, genView]);

  useEffect(() => {
    const onPopState = () => {
      lastPushedUrlRef.current = window.location.pathname;
      const { session, project, gen } = readUrlState();
      if (gen) {
        setGenView(true);
        setSelectedProjectId(null);
        setSelectedSessionId(null);
      } else if (project) {
        setGenView(false);
        setSelectedProjectId(project);
        setSelectedSessionId(null);
      } else {
        setGenView(false);
        setSelectedProjectId(null);
        setSelectedSessionId(session);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
      if (projectMenuRef.current && !projectMenuRef.current.contains(event.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    document.addEventListener("click", handleClickOutside);
    return () => {
      document.removeEventListener("click", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.agentModels) {
          setAgentModelsConfig(data.agentModels);
        }
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        runnerSelectRef.current &&
        !runnerSelectRef.current.contains(event.target as Node)
      ) {
        setRunnerDropdownOpen(false);
      }
      if (
        agentSelectRef.current &&
        !agentSelectRef.current.contains(event.target as Node)
      ) {
        setAgentDropdownOpen(false);
      }
      if (
        modelSelectRef.current &&
        !modelSelectRef.current.contains(event.target as Node)
      ) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener("click", handleClickOutside);
    return () => {
      document.removeEventListener("click", handleClickOutside);
    };
  }, []);

  const { execCards, returnMsgIds } = useMemo(() => {
    const cards = new Map<string, ExecCardInfo>();
    const retIds = new Set<string>();
    const unmatchedAgent: string[] = [];
    const unmatchedScript: string[] = [];
    let lastUserPrompt = "";

    const validMessages = Array.isArray(messages) ? messages.filter((m) => !m.deleted) : [];
    for (const msg of validMessages) {
      if (msg.role === "user" && msg.type === "chat-user") {
        lastUserPrompt = msg.content;
      }

      if (
        msg.role === "system" &&
        (msg.type === "agent-run" || msg.type === "detached-agent-run" || msg.type === "script-run")
      ) {
        const parsed = parseExecCommand(msg.content);
        cards.set(msg.id, {
          runMsg: msg,
          returnMsg: null,
          isScript: msg.type === "script-run",
          commandLabel: parsed.label,
          command: parsed.command,
          agentType: msg.resolvedAgentType,
          prompt: msg.prompt || lastUserPrompt || undefined,
          isQuickCard: msg.type === "script-run" && !!msg.prompt && msg.prompt.startsWith("!"),
        });
        if (msg.type === "script-run") {
          unmatchedScript.push(msg.id);
        } else {
          unmatchedAgent.push(msg.id);
        }
        continue;
      }

      if (msg.type === "agent-return" || msg.type === "detached-agent-return" || msg.type === "script-return") {
        let card: ExecCardInfo | undefined;

        if (msg.parentId && cards.has(msg.parentId)) {
          card = cards.get(msg.parentId)!;
          const queue = card.isScript ? unmatchedScript : unmatchedAgent;
          const idx = queue.indexOf(msg.parentId);
          if (idx !== -1) queue.splice(idx, 1);
        } else {
          const queue =
            msg.type === "agent-return" || msg.type === "detached-agent-return" ? unmatchedAgent : unmatchedScript;
          if (queue.length > 0) {
            card = cards.get(queue.shift()!)!;
          }
        }

        if (card && !card.returnMsg) {
          card.returnMsg = msg;
          retIds.add(msg.id);
        }
      }
    }

    return { execCards: cards, returnMsgIds: retIds };
  }, [messages]);

  const loadRunners = useCallback(() => {
    fetch("/api/runners")
      .then((r) => r.json())
      .then((data: Runner[]) => {
        if (!Array.isArray(data)) return;
        setRunners(data);
        if (data.length > 0 && !runnerId) {
          const onlineRunner = data.find((r) => r.connected);
          if (onlineRunner) {
            setRunnerId(onlineRunner.id);
          } else {
            setRunnerId(data[0].id);
          }
        }
      })
      .catch(console.error);
  }, [runnerId]);

  const handleSelectRunner = useCallback((id: string) => {
    setRunnerId(id);
    setRunners((current) => [
      ...current.filter((runner) => runner.id === id),
      ...current.filter((runner) => runner.id !== id),
    ]);
    fetch("/api/runners/recent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runnerId: id }),
    }).catch(console.error);
  }, []);

  const loadProjects = useCallback(() => {
    fetch("/api/projects")
      .then((r) => r.json())
      .then((data: Project[]) => {
        if (Array.isArray(data)) setProjects(data);
      })
      .catch(console.error);
  }, []);

  const loadArchivedSessions = useCallback(() => {
    fetch("/api/sessions/archived")
      .then((r) => r.json())
      .then((data: Session[]) => {
        if (Array.isArray(data)) setArchivedSessions(data);
      })
      .catch(console.error);
  }, []);

  const checkArchivedSessions = useCallback(() => {
    fetch("/api/sessions/archived/exists")
      .then((r) => r.json())
      .then((data: { exists: boolean }) => {
        setHasArchived(!!data.exists);
      })
      .catch(console.error);
  }, []);

  const commitPendingArchive = useCallback(async () => {
    if (!pendingArchiveRef.current) return;
    const { id, session, wasSelected, timerId } = pendingArchiveRef.current;
    clearTimeout(timerId);
    pendingArchiveRef.current = null;
    setPendingArchive(null);

    try {
      const res = await fetch(`/api/sessions/${id}/archive`, { method: "POST" });
      if (res.ok) {
        checkArchivedSessions();
      } else {
        setSessions((prev) => {
          if (prev.some((s) => s.id === id)) return prev;
          return [session, ...prev];
        });
        if (wasSelected) {
          setSelectedSessionId(id);
        }
        const data = await res.json();
        setApiError({ title: "Archive Session Error", message: data.error || "Failed to archive session" });
      }
    } catch (err: any) {
      console.error(err);
      setSessions((prev) => {
        if (prev.some((s) => s.id === id)) return prev;
        return [session, ...prev];
      });
      if (wasSelected) {
        setSelectedSessionId(id);
      }
      setApiError({ title: "Archive Session Error", message: err.message || "Failed to archive session" });
    }
  }, [checkArchivedSessions]);

  const handleSwipeArchiveSession = useCallback((id: string) => {
    if (pendingArchiveRef.current) {
      commitPendingArchive();
    }

    const sessionToArchive = sessions.find((s) => s.id === id);
    if (!sessionToArchive) return;

    const wasSelected = selectedSessionId === id;

    // Immediately hide from sessions list
    setSessions((prev) => prev.filter((s) => s.id !== id));

    // If currently selected, hide from main view as well
    if (wasSelected) {
      setSelectedSessionId(null);
      setMessages([]);
      setSessionLog("");
      setActiveLogMsgId(null);
      setLogModalOpen(false);
    }

    const timerId = setTimeout(() => {
      commitPendingArchive();
    }, 3000);

    const pendingItem = {
      id,
      session: sessionToArchive,
      name: sessionToArchive.name || "Untitled",
      wasSelected,
      timerId,
    };

    pendingArchiveRef.current = pendingItem;
    setPendingArchive({
      id,
      session: sessionToArchive,
      name: sessionToArchive.name || "Untitled",
      wasSelected,
    });
  }, [sessions, selectedSessionId, commitPendingArchive]);

  const handleUndoArchiveSession = useCallback(() => {
    if (!pendingArchiveRef.current) return;
    const { id, session, wasSelected, timerId } = pendingArchiveRef.current;
    clearTimeout(timerId);
    pendingArchiveRef.current = null;
    setPendingArchive(null);

    // Unhide the session in sessions list
    setSessions((prev) => {
      if (prev.some((s) => s.id === id)) return prev;
      return [session, ...prev];
    });

    // If it was selected before, restore selection
    if (wasSelected) {
      setSelectedSessionId(id);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (pendingArchiveRef.current) {
        clearTimeout(pendingArchiveRef.current.timerId);
        const { id } = pendingArchiveRef.current;
        pendingArchiveRef.current = null;
        fetch(`/api/sessions/${id}/archive`, { method: "POST" }).catch(console.error);
      }
    };
  }, []);

  const handleOpenArchivedSessions = async () => {
    if (pendingArchiveRef.current) {
      await commitPendingArchive();
    }
    setArchivedView(true);
    setSelectedProjectId(null);
    loadArchivedSessions();
  };

  const handleCloseArchivedSessions = () => {
    setArchivedView(false);
  };

  const handleSelectArchivedSession = (id: string) => {
    setGenView(false);
    setSelectedSessionId(id);
    setSelectedProjectId(null);
    setIsNewSession(false);
    setIsNewDraft(false);
    setSidebarOpen(false);
    setActiveLogMsgId(null);
    setLogModalOpen(false);
    setMenuOpen(false);
  };

  const handleArchiveSession = async (id: string) => {
    if (pendingArchiveRef.current) {
      if (pendingArchiveRef.current.id === id) {
        await commitPendingArchive();
        return;
      }
      await commitPendingArchive();
    }
    try {
      const res = await fetch(`/api/sessions/${id}/archive`, { method: "POST" });
      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.id !== id));
        if (selectedSessionId === id) {
          setSelectedSessionId(null);
          setMessages([]);
          setSessionLog("");
          setActiveLogMsgId(null);
          setLogModalOpen(false);
        }
        checkArchivedSessions();
      } else {
        const data = await res.json();
        setApiError({ title: "Archive Session Error", message: data.error || "Failed to archive session" });
      }
    } catch (err: any) {
      console.error(err);
      setApiError({ title: "Archive Session Error", message: err.message || "Failed to archive session" });
    }
  };

  const handleTogglePinSession = async (id: string, pinned: boolean) => {
    try {
      const res = await fetch(`/api/sessions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned }),
      });
      if (res.ok) {
        const updated: Session = await res.json();
        setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
      } else {
        const data = await res.json();
        setApiError({ title: "Pin Session Error", message: data.error || "Failed to update pin state" });
      }
    } catch (err: any) {
      console.error(err);
      setApiError({ title: "Pin Session Error", message: err.message || "Failed to update pin state" });
    }
  };

  const handleUnarchiveSession = async (id: string) => {
    try {
      const res = await fetch(`/api/sessions/${id}/unarchive`, { method: "POST" });
      if (res.ok) {
        const updated: Session = await res.json();
        setArchivedSessions((prev) => prev.filter((s) => s.id !== id));
        setSessions((prev) => [...prev.filter((s) => s.id !== id), updated]);
        if (selectedSessionId === id) {
          setSelectedSessionId(null);
          setMessages([]);
          setSessionLog("");
          setActiveLogMsgId(null);
          setLogModalOpen(false);
        }
        checkArchivedSessions();
      } else {
        const data = await res.json();
        setApiError({ title: "Unarchive Session Error", message: data.error || "Failed to unarchive session" });
      }
    } catch (err: any) {
      console.error(err);
      setApiError({ title: "Unarchive Session Error", message: err.message || "Failed to unarchive session" });
    }
  };

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => {
        setToast(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  useInitialLoad({
    initUrl,
    setSessions,
    setSelectedSessionId,
    setTaskQueue,
    setAgentCommands,
    loadProjects,
    loadRunners,
  });

  useEffect(() => {
    checkArchivedSessions();
  }, [checkArchivedSessions]);

  useEffect(() => {
    if (!selectedSessionId) {
      setMessages([]);
      return;
    }
    fetch(`/api/messages?sessionId=${selectedSessionId}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Message[]) => setMessages(Array.isArray(data) ? data.filter((m) => !m.deleted) : []))
      .catch((err) => {
        console.error(err);
        setMessages([]);
      });
  }, [selectedSessionId]);

  const draftKeyRef = useRef<string>(selectedSessionId ?? "__new__");
  const isSendingPromptRef = useRef(false);
  useEffect(() => {
    const key = selectedSessionId ?? "__new__";
    draftKeyRef.current = key;
    try {
      setPrompt(localStorage.getItem(DRAFT_STORAGE_PREFIX + key) ?? "");
    } catch {
      setPrompt("");
    }
  }, [selectedSessionId]);

  useEffect(() => {
    if (isSendingPromptRef.current) return;
    try {
      const key = DRAFT_STORAGE_PREFIX + draftKeyRef.current;
      if (prompt) localStorage.setItem(key, prompt);
      else localStorage.removeItem(key);
    } catch {
      // localStorage unavailable (private mode / quota) — draft persistence best-effort only
    }
  }, [prompt]);

  useEffect(() => {
    if (!selectedSessionId || !activeLogMsgId) {
      setSessionLog("");
      return;
    }
    fetch(`/api/sessions/${selectedSessionId}/log?messageId=${activeLogMsgId}`)
      .then((r) => r.json())
      .then((data: { log: string }) => setSessionLog(data.log || ""))
      .catch(console.error);
  }, [selectedSessionId, activeLogMsgId]);

  const lastScrolledSessionIdRef = useRef<string | null>(null);
  useEffect(() => {
    const isNewEntry = lastScrolledSessionIdRef.current !== selectedSessionId;
    chatBottomRef.current?.scrollIntoView({ behavior: isNewEntry ? "auto" : "smooth" });
    if (messages.length > 0) lastScrolledSessionIdRef.current = selectedSessionId;
  }, [messages, isRunning, selectedSessionId]);

  // Exec cards fetch their rendered content (cached HTML, verified links) asynchronously,
  // growing individual card heights after the initial scroll above. #chat-area itself has a
  // fixed CSS height (it's the overflow-y:auto container), so watching it directly never
  // fires — observe its message-card children instead, which do resize as content streams in.
  useEffect(() => {
    if (!mounted || !selectedSessionId) return;
    const container = document.getElementById("chat-area");
    if (!container) return;

    let stick = true;
    const scrollToEnd = () => {
      if (stick) chatBottomRef.current?.scrollIntoView({ behavior: "auto" });
    };

    const resizeObserver = new ResizeObserver(scrollToEnd);
    const observeChildren = () => {
      Array.from(container.children).forEach((child) => resizeObserver.observe(child));
    };
    observeChildren();

    const mutationObserver = new MutationObserver(() => {
      observeChildren();
      scrollToEnd();
    });
    mutationObserver.observe(container, { childList: true });

    const timer = setTimeout(() => {
      stick = false;
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    }, 2000);

    return () => {
      stick = false;
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      clearTimeout(timer);
    };
  }, [selectedSessionId, mounted]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const handler = (e: MediaQueryListEvent) => {
      if (e.matches) setSidebarOpen(false);
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const handleDeleteSession = async (id: string) => {
    setConfirmDialog({
      message:
        "Delete this session? All messages and logs will be permanently removed.",
      onConfirm: async () => {
        setConfirmDialog(null);
        if (pendingArchiveRef.current?.id === id) {
          clearTimeout(pendingArchiveRef.current.timerId);
          pendingArchiveRef.current = null;
          setPendingArchive(null);
        }
        try {
          const res = await fetch(`/api/sessions/${id}`, {
            method: "DELETE",
          });
          if (res.ok) {
            setSessions((prev) => prev.filter((s) => s.id !== id));
            setArchivedSessions((prev) => prev.filter((s) => s.id !== id));
            if (selectedSessionId === id) {
              setSelectedSessionId(null);
              setMessages([]);
              setSessionLog("");
              setActiveLogMsgId(null);
              setLogModalOpen(false);
            }
          } else {
            const data = await res.json();
            setApiError({
              title: "Delete Session Error",
              message: data.error || "Failed to delete session",
            });
          }
        } catch (err: any) {
          console.error(err);
          setApiError({
            title: "Delete Session Error",
            message:
              err.message || "An error occurred while deleting the session.",
          });
        }
      },
    });
  };

  const handleSelectChatFsItem = (absolutePath: string) => {
    const selectedProject = selectedProjectId
      ? projects.find((project) => project.id === selectedProjectId)
      : undefined;
    const root = chatFsMode === "project-run"
      ? selectedProject?.repoPath || "/"
      : selectedSession?.repoPath || repoPath;
    let relativePath = absolutePath;
    if (root) {
      if (absolutePath === root) {
        relativePath = ".";
      } else if (absolutePath.startsWith(root)) {
        relativePath = absolutePath.substring(root.length);
        if (relativePath.startsWith("/")) {
          relativePath = relativePath.substring(1);
        }
      }
    }

    if (chatFsMode === "run") {
      setChatFsModalOpen(false);
      setShowCommandMenu(false);
      const runPath = relativePath === "."
        ? "./"
        : (!relativePath.startsWith("/") && !relativePath.startsWith("./")
          ? `./${relativePath}`
          : relativePath);
      const insertText = "!" + runPath;
      setPrompt(insertText);
      const el = textareaRef.current;
      if (el) {
        requestAnimationFrame(() => {
          el.focus();
          el.selectionStart = el.selectionEnd = insertText.length;
          el.style.height = "auto";
          el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
        });
      }
      return;
    }

    if (chatFsMode === "project-run") {
      setChatFsModalOpen(false);
      const runPath = relativePath === "."
        ? "./"
        : (!relativePath.startsWith("/") && !relativePath.startsWith("./")
          ? `./${relativePath}`
          : relativePath);
      const command = /^[A-Za-z0-9_./-]+$/.test(runPath)
        ? runPath
        : `'${runPath.replaceAll("'", "'\"'\"")}'`;
      setProjectScriptCommand(command);
      setProjectScriptCommandOpen(true);
      return;
    }

    const insertPath = isNewSession ? absolutePath : relativePath;

    const el = textareaRef.current;
    if (el) {
      const selectionStart = el.selectionStart;
      const value = prompt;
      let newValue = value;
      let newCursorPos = selectionStart;

      if (selectionStart > 0 && value[selectionStart - 1] === "@") {
        newValue = value.substring(0, selectionStart) + insertPath + value.substring(selectionStart);
        newCursorPos = selectionStart + insertPath.length;
      } else {
        newValue = value.substring(0, selectionStart) + "@" + insertPath + value.substring(selectionStart);
        newCursorPos = selectionStart + 1 + insertPath.length;
      }

      setPrompt(newValue);

      requestAnimationFrame(() => {
        el.focus();
        el.selectionStart = el.selectionEnd = newCursorPos;
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
      });
    } else {
      if (prompt.endsWith("@")) {
        setPrompt(prompt + insertPath);
      } else {
        setPrompt(prompt + "@" + insertPath);
      }
    }
    setChatFsModalOpen(false);
  };

  // File selection only stages the files; they are uploaded together with the
  // message text once the user actually hits Send (see useSessionSubmit).
  const handleSelectFile = (files: File[]) => setPendingFiles((prev) => [...prev, ...files]);
  const handleRemovePendingFile = (index: number) => setPendingFiles((prev) => prev.filter((_, i) => i !== index));

  const uploadPendingFile = async (
    file: File,
    targetRunnerId: string,
    targetSessionId?: string
  ): Promise<{ path: string; serverFilename?: string; name: string; size: number; mimeType?: string }> => {
    if (!targetRunnerId) {
      throw new Error("Select a runner before uploading a file");
    }
    const formData = new FormData();
    formData.append("file", file);
    formData.append("runner", targetRunnerId);
    if (targetSessionId) {
      formData.append("sessionId", targetSessionId);
    }

    const res = await fetch("/api/upload", { method: "POST", body: formData });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to upload file");
    }
    return {
      path: data.path,
      serverFilename: data.serverFilename,
      name: file.name,
      size: file.size,
      mimeType: file.type || undefined,
    };
  };

  const { handlePromptChange, handleNewSessionCommand, handleRenameSessionCommand, handleAgentCommand, handleSelectScriptCommand, handleSubmit, handleKeyDown, handleSendMessage, commandMenuIndex, pendingConfirmation, resolvePendingConfirmation, cancelPendingConfirmation, isSubmitting, incompleteMessage, resolveIncompleteMessage } = useSessionSubmit({
    prompt,
    repoPath,
    agentType,
    runnerId,
    isNewSession,
    isNewDraft,
    pendingFiles,
    setPendingFiles,
    uploadPendingFile,
    draftTrigger,
    draftAt,
    sendScheduledAt,
    setSendScheduledAt,
    pendingSendTrigger,
    setPendingSendTrigger,
    showCommandMenu,
    selectedSession,
    selectedSessionId,
    textareaRef,
    setPrompt,
    isSendingPromptRef,
    setShowCommandMenu,
    setSessions,
    setSelectedSessionId,
    setIsNewSession,
    setIsNewDraft,
    setMessages,
    setSessionLog,
    setActiveLogMsgId,
    setLogModalOpen,
    setTaskQueue,
    setApiError,
    setToast,
    loadProjects,
    agentCommands,
    onRunScript: handleRunScript,
    onDeleteSession: handleDeleteSession,
    onRenameSession: (id, newName) => handleRenameSession(id, newName),
    onTriggerFsModal: () => {
      setChatFsMode("insert");
      const sessionRunnerId = selectedSession?.runnerId || runnerId;
      const path = selectedSession?.repoPath || repoPath || "/";
      openChatFsModal(sessionRunnerId, path);
    },
    isSessionPathMissing,
    selectedModel,
    onClearSelectedModel: () => setSelectedModel(""),
    costFirst,
    hasAvailableAgents,
  });

  const handleTriggerRunFileSelector = () => {
    setChatFsMode("run");
    if (textareaRef.current) {
      textareaRef.current.blur();
    }
    const sessionRunnerId = selectedSession?.runnerId || runnerId;
    const path = selectedSession?.repoPath || repoPath || "/";
    openChatFsModal(sessionRunnerId, path);
  };

  const handleSelectProjectScriptFile = () => {
    const project = selectedProjectId ? projects.find((item) => item.id === selectedProjectId) : undefined;
    if (!project) return;
    setChatFsMode("project-run");
    openChatFsModal(project.runnerId, project.repoPath);
  };

  const handleRunProjectScript = async (commandOverride?: string) => {
    const command = (typeof commandOverride === "string" ? commandOverride : projectScriptCommand).trim();
    if (!selectedProjectId || !command) return;
    setIsRunningProjectScript(true);
    const tempTaskId = `project-script-${selectedProjectId}-${Date.now()}`;
    setTaskQueue((prev) => [...prev, {
      id: tempTaskId,
      type: "script",
      name: `Script: ${command}`,
      command,
      scriptName: command,
      sessionId: "",
      projectId: selectedProjectId,
      status: "running",
      createdAt: Date.now(),
    }]);
    try {
      const response = await fetch(`/api/projects/${selectedProjectId}/run-script`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command }),
      });
      if (!response.ok) {
        const data = await response.json();
        setApiError({ title: "Run Project Script Error", message: data.error || "Failed to run script" });
        setTaskQueue((prev) => prev.filter((task) => task.id !== tempTaskId));
        return;
      }
      const data = await response.json();
      setTaskQueue((prev) => prev.map((task) => task.id === tempTaskId
        ? { ...task, id: data.taskId, messageId: data.messageId, command, scriptName: command }
        : task));
      loadScriptHistory(selectedProjectId);
      setProjectScriptCommandOpen(false);
      setProjectScriptCommand("");
    } catch (error: any) {
      setApiError({ title: "Run Project Script Error", message: error.message || "Failed to run script" });
      setTaskQueue((prev) => prev.filter((task) => task.id !== tempTaskId));
    } finally {
      setIsRunningProjectScript(false);
    }
  };

  const handleStopProjectScript = async (msgId: string) => {
    try {
      await fetch("/api/tasks/kill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "", messageId: msgId }),
      });
    } catch (err) {
      console.error("Failed to stop project script:", err);
    }
  };

  const handleOpenGen = () => {
    setGenView(true);
    setSelectedSessionId(null);
    setSelectedProjectId(null);
    setIsNewSession(false);
    setIsNewDraft(false);
    setSidebarOpen(false);
    setActiveLogMsgId(null);
    setLogModalOpen(false);
    setMenuOpen(false);
  };

  const handleSetCostFirst = (value: boolean) => {
    setCostFirst(value);
    if (value) {
      setAgentType("auto");
      setSelectedModel("");
      setAgentDropdownOpen(false);
      setModelDropdownOpen(false);
    }
  };

  const handleNewSession = () => {
    setGenView(false);
    setSelectedSessionId(null);
    setSelectedProjectId(null);
    setIsNewSession(true);
    setIsNewDraft(false);
    setCostFirst(false);
    setSelectedModel("");
    setDraftTrigger("codebaseReady");
    setDraftAt(null);
    setMessages([]);
    setSidebarOpen(false);
    setSessionLog("");
    setActiveLogMsgId(null);
    setLogModalOpen(false);
    setMenuOpen(false);
    loadProjects();
  };

  // The pending todo message backing the current draft/pending session (if any).
  const pendingDraftTodoId = useMemo(
    () =>
      messages.find(
        (m) =>
          m.type === "user-todo" &&
          m.todoStatus === "pending" &&
          (m.todoTrigger?.kind === "manual" || m.todoTrigger?.kind === "codebaseReady"),
      )?.id,
    [messages],
  );

  const handleTodoAction = useCallback(
    async (messageId: string, body: { action: "cancel" | "sendNow" | "changeTrigger"; trigger?: { kind: string } }) => {
      if (!selectedSessionId) return;
      try {
        const res = await fetch(`/api/sessions/${selectedSessionId}/todo-messages/${messageId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const data = await res.json();
          setApiError({ title: "Todo Message Error", message: data.error || "Failed to update todo message" });
        }
      } catch (err: any) {
        console.error(err);
        setApiError({ title: "Todo Message Error", message: err.message || "Failed to update todo message" });
      }
    },
    [selectedSessionId, setApiError],
  );

  const handleCancelTodo = useCallback((messageId: string) => handleTodoAction(messageId, { action: "cancel" }), [handleTodoAction]);
  const handleSendTodoNow = useCallback((messageId: string) => handleTodoAction(messageId, { action: "sendNow" }), [handleTodoAction]);
  const handleChangeTodoTrigger = useCallback(
    (messageId: string, trigger: { kind: string }) => handleTodoAction(messageId, { action: "changeTrigger", trigger }),
    [handleTodoAction],
  );

  const handleSendDraftNow = useCallback(() => {
    if (pendingDraftTodoId) handleSendTodoNow(pendingDraftTodoId);
  }, [pendingDraftTodoId, handleSendTodoNow]);

  const handleToggleDraftTrigger = useCallback(() => {
    if (!pendingDraftTodoId) return;
    const current = messages.find((m) => m.id === pendingDraftTodoId)?.todoTrigger?.kind;
    handleChangeTodoTrigger(pendingDraftTodoId, { kind: current === "codebaseReady" ? "manual" : "codebaseReady" });
  }, [pendingDraftTodoId, messages, handleChangeTodoTrigger]);

  const handleStopExecCard = async (msgId: string) => {
    if (!selectedSessionId) return;
    try {
      // Optimistic update: instantly add a stopped message to the state to refresh ExecCard
      const isScript = execCards.get(msgId)?.isScript ?? false;
      const optimisticReturnMsg: Message = {
        id: `optimistic-stopped-${msgId}`,
        sessionId: selectedSessionId,
        role: "system",
        content: "🛑 Stopped by user",
        type: isScript ? "script-return" : "agent-return",
        parentId: msgId,
        createdAt: new Date().toISOString(),
      };

      setMessages((prev) => {
        if (prev.some((m) => m.parentId === msgId && (m.type === "agent-return" || m.type === "script-return"))) {
          return prev;
        }
        return [...prev, optimisticReturnMsg];
      });

      await fetch("/api/tasks/kill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: selectedSessionId, messageId: msgId }),
      });
    } catch (err) {
      console.error("Failed to stop task:", err);
    }
  };

  const handleRestartScriptCard = async (msgId: string, command: string) => {
    if (!selectedSessionId) return;
    try {
      await fetch(`/api/sessions/${selectedSessionId}/restart-script`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command, messageId: msgId }),
      });
      // Runner restarts in-place — no state update needed.
    } catch (err) {
      console.error("Failed to restart script:", err);
    }
  };

  const handleDeleteScriptCard = async (msgId: string) => {
    if (!selectedSessionId) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId || m.parentId === msgId ? { ...m, deleted: true } : m
      )
    );
    try {
      const res = await fetch(`/api/sessions/${selectedSessionId}/messages/${msgId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        console.error("Failed to delete script message:", await res.text());
        fetch(`/api/messages?sessionId=${selectedSessionId}`)
          .then((r) => (r.ok ? r.json() : []))
          .then((data: Message[]) => setMessages(Array.isArray(data) ? data.filter((m) => !m.deleted) : []))
          .catch(console.error);
      }
    } catch (err) {
      console.error("Failed to delete script message:", err);
    }
  };

  const handleSwitchAgent = async (newAgentType: string, model?: string) => {
    if (!selectedSessionId) return;
    try {
      const res = await fetch(`/api/sessions/${selectedSessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentType: newAgentType, model: model ?? "" }),
      });
      if (res.ok) {
        const updated = await res.json();
        setSessions((prev) => prev.map((s) => (s.id === selectedSessionId ? updated : s)));
      }
    } catch (err) {
      console.error("Failed to switch agent:", err);
    }
  };

  const handleRerunCard = async (cardInfo: ExecCardInfo, options?: { useSessionAgent?: boolean }) => {
    if (!selectedSessionId) return;
    if (cardInfo.isScript) {
      try {
        const res = await fetch(`/api/sessions/${selectedSessionId}/restart-script`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command: cardInfo.commandLabel, messageId: cardInfo.runMsg.id }),
        });
        if (!res.ok) throw new Error(await res.text());
        if (cardInfo.returnMsg) {
          setMessages((prev) => prev.map((message) =>
            message.id === cardInfo.returnMsg?.id ? { ...message, deleted: true } : message,
          ));
        }
      } catch (err) {
        console.error("Failed to rerun script:", err);
      }
    } else {
      try {
        await fetch(`/api/sessions/${selectedSessionId}/rerun-agent`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messageId: cardInfo.runMsg.id,
            ...(options?.useSessionAgent ? { useSessionAgent: true } : {}),
          }),
        });
      } catch (err) {
        console.error("Failed to rerun agent:", err);
      }
    }
  };

  const handleSelectProject = (projectId: string) => {
    if (selectedSessionId) {
      setPreviousSessionId(selectedSessionId);
    }
    setGenView(false);
    setSelectedProjectId(projectId);
    setSelectedSessionId(null);
    setIsNewSession(false);
    setIsNewDraft(false);
    setSidebarOpen(false);
    setActiveLogMsgId(null);
    setLogModalOpen(false);
    setMenuOpen(false);
  };

  const handleBackFromProject = () => {
    if (previousSessionId && sessions.some((s) => s.id === previousSessionId)) {
      handleSelectSession(previousSessionId);
    } else if (typeof window !== "undefined" && window.history.length > 1) {
      window.history.back();
    } else {
      setSelectedProjectId(null);
      const fallbackSession = sessions.find((s) => s.projectId === selectedProjectId);
      if (fallbackSession) {
        handleSelectSession(fallbackSession.id);
      }
    }
  };

  const markSessionViewed = useCallback((id: string) => {
    fetch(`/api/sessions/${id}/view`, { method: "POST" })
      .then((r) => (r.ok ? r.json() : null))
      .then((updated) => {
        if (updated) setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
      })
      .catch(console.error);
  }, []);

  const handleSelectSession = (id: string) => {
    setGenView(false);
    setSelectedSessionId(id);
    setSelectedProjectId(null);
    setIsNewSession(false);
    setIsNewDraft(false);
    setSidebarOpen(false);
    setActiveLogMsgId(null);
    setLogModalOpen(false);
    setMenuOpen(false);

    markSessionViewed(id);
  };

  // If the session currently open finishes (running -> done/error) while the
  // user is looking at it, clear its unread flag immediately instead of
  // waiting for them to leave and re-enter — it shouldn't count as "unread"
  // when they're already staring at the result.
  useEffect(() => {
    if (!selectedSessionId) return;
    const session = sessions.find((s) => s.id === selectedSessionId);
    if (session && isUnviewedCompletion(session)) {
      markSessionViewed(selectedSessionId);
    }
  }, [selectedSessionId, sessions, markSessionViewed]);

  const handleRenameSession = async (id: string, newName: string) => {
    if (!newName.trim()) return;
    try {
      const res = await fetch(`/api/sessions/${id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: newName.trim() }),
      });
      if (res.ok) {
        const updated = await res.json();
        setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
        setRenameModal(null);
      } else {
        const data = await res.json();
        setApiError({
          title: "Rename Session Error",
          message: data.error || "Failed to rename session",
        });
      }
    } catch (err: any) {
      console.error(err);
      setApiError({
        title: "Rename Session Error",
        message: err.message || "An error occurred while renaming the session.",
      });
    }
  };

  const selectedRunnerConnected = useMemo(() => {
    const activeId = selectedSession ? selectedSession.runnerId : runnerId;
    const r = runners.find((r) => r.id === activeId);
    return r ? r.connected : false;
  }, [runners, runnerId, selectedSession]);

  useEffect(() => {
    if (
      !selectedSessionId ||
      !selectedSession ||
      selectedSession.noProject ||
      !selectedSession.repoPath ||
      !selectedRunnerConnected
    ) {
      setIsSessionPathMissing(false);
      return;
    }

    let active = true;
    fetch(`/api/sessions/${selectedSessionId}/path-status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.runnerConnected) {
          setIsSessionPathMissing(!data.exists);
        } else {
          setIsSessionPathMissing(false);
        }
      })
      .catch((err) => {
        console.error("Failed to check session path status:", err);
      });

    return () => {
      active = false;
    };
  }, [
    selectedSessionId,
    selectedSession?.repoPath,
    selectedSession?.runnerId,
    selectedSession?.noProject,
    selectedRunnerConnected,
  ]);

  useEffect(() => {
    if (isNewSession || isNewDraft) {
      loadProjects();
    }
  }, [isNewSession, isNewDraft, runnerId, loadProjects]);

  const prevRunnerIdRef = useRef(runnerId);
  useEffect(() => {
    if (prevRunnerIdRef.current && prevRunnerIdRef.current !== runnerId) {
      setRepoPath("");
    }
    prevRunnerIdRef.current = runnerId;
  }, [runnerId]);

  const isDraftSession = !!pendingDraftTodoId;
  const isDraftAutoSend = messages.find((m) => m.id === pendingDraftTodoId)?.todoTrigger?.kind === "codebaseReady";

  const canSubmit =
    !isSubmitting &&
    hasAvailableAgents &&
    selectedRunnerConnected &&
    !isArchivedSession &&
    !isSessionPathMissing &&
    (isNewDraft
      ? !!runnerId && prompt.trim().length > 0
      : isNewSession
        ? !!runnerId
        : isDraftSession
          ? true
          : prompt.trim().length > 0 && !!selectedSessionId);

  const getSendTooltip = () => {
    if (!runners.some((runner) => runner.connected)) {
      return "Connect a Runner to select an agent and send messages.";
    }
    if (!selectedRunnerConnected) {
      return "Runner is offline";
    }
    if (isSessionPathMissing) {
      return "Path does not exist on runner. Chat is disabled.";
    }
    if (isArchivedSession) {
      return "Session is archived. Unarchive it to send messages.";
    }
    if (!hasAvailableAgents) {
      return "Install an Agent CLI on this Runner to send messages.";
    }
    if (isNewDraft) {
      if (!runnerId) {
        return "Please select a runner first";
      }
      if (!prompt.trim()) {
        return "Describe what you want to do";
      }
      return "Save TODO Message (Enter)";
    }
    if (isNewSession) {
      if (!runnerId) {
        return "Please select a runner first";
      }
      if (!prompt.trim()) {
        return "Create Blank Session";
      }
      if (sendScheduledAt) {
        return `Will send at ${new Date(sendScheduledAt).toLocaleString()}`;
      }
      if (pendingSendTrigger === "manual") {
        return "Will be queued to send manually later";
      }
      if (pendingSendTrigger === "codebaseReady") {
        return "Will send once the codebase is clean";
      }
      return "Send (Enter)";
    } else if (isDraftSession) {
      return prompt.trim().length > 0 ? "Send (Enter)" : "Send this draft now";
    } else {
      if (!selectedSessionId) {
        return "No active session selected";
      }
      if (prompt.trim().length === 0) {
        return "Please enter a message";
      }
      if (sendScheduledAt) {
        return `Will send at ${new Date(sendScheduledAt).toLocaleString()}`;
      }
      if (pendingSendTrigger === "manual") {
        return "Will be queued to send manually later";
      }
      if (pendingSendTrigger === "codebaseReady") {
        return "Will send once the codebase is clean";
      }
      if (isAgentRunning) {
        return "Agent is working — message will be sent once it finishes";
      }
      return "Send (Enter)";
    }
  };

  const activeLogMsg = messages.find((m) => m.id === activeLogMsgId);
  const isScriptLog = activeLogMsg?.type === "script-run";

  if (!mounted) {
    return null;
  }

  // ── Render ──
  return (
    <div className="app" style={viewportStyles}>
      {/* Header */}
      <header className="header">
        {/* Hamburger: mobile only */}
        <button
          className="menu-btn"
          onClick={() => setSidebarOpen(true)}
          id="menu-btn"
          aria-label="Open session list"
          style={{ position: "relative" }}
        >
          <IconMenu />
          {unviewedCompletionCount > 0 && (
            <span className="task-queue-badge">{unviewedCompletionCount}</span>
          )}
        </button>

        <div className="header-logo">
          <IconLogo />
          <span className="header-title">Arondo</span>
        </div>
        <span className="header-subtitle">Release from anywhere, any device</span>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            marginLeft: "auto",
            position: "relative",
          }}
        >
          <TodoMessagesButton
            wsInstance={wsInstance}
            onSelectSession={handleSelectSession}
          />

          <div className="task-queue-wrapper">
            <Link
              href="/tasks"
              className="task-queue-btn"
              title="Task Queue"
              aria-label="View running tasks"
            >
              <IconTaskQueue />
              {taskQueue.length > 0 && (
                <span className="task-queue-live-dot" />
              )}
            </Link>
          </div>

          <button
            onClick={() => window.location.reload()}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 4,
              borderRadius: "var(--radius-sm)",
              transition: "all 0.2s ease",
            }}
            title="Refresh App"
            aria-label="Refresh application data"
            onMouseEnter={(e) => e.currentTarget.style.color = "var(--text-primary)"}
            onMouseLeave={(e) => e.currentTarget.style.color = "var(--text-secondary)"}
          >
            <IconRefresh />
          </button>

          <div
            className={`status-dot ${connected ? "connected" : ""}`}
            suppressHydrationWarning
            title={connected ? "Live" : "Connecting…"}
          />
        </div>
      </header>

      <AppSidebar
        sidebarOpen={sidebarOpen}
        onCloseSidebar={() => setSidebarOpen(false)}
        sortedSessions={sortedSessions}
        projects={projects}
        runners={runners}
        selectedSessionId={selectedSessionId}
        onSelectSession={handleSelectSession}
        onNewSession={handleNewSession}
        genActive={genView}
        onOpenGen={handleOpenGen}
        onDeleteSession={handleDeleteSession}
        onArchiveSession={handleArchiveSession}
        onSwipeArchiveSession={handleSwipeArchiveSession}
        pendingArchive={pendingArchive}
        onUndoArchive={handleUndoArchiveSession}
        onTogglePinSession={handleTogglePinSession}
        onOpenRenameModal={(id, currentName) => {
          setRenameModal({ sessionId: id, currentName });
          setRenameInput(currentName);
        }}
        archivedView={archivedView}
        archivedSessions={archivedSessions}
        hasArchived={hasArchived}
        onOpenArchivedSessions={handleOpenArchivedSessions}
        onCloseArchivedSessions={handleCloseArchivedSessions}
        onSelectArchivedSession={handleSelectArchivedSession}
        onLogout={() => {
          setConfirmDialog({
            message: "Are you sure you want to log out?",
            title: "Log Out",
            confirmLabel: "Log Out",
            danger: false,
            onConfirm: () => {
              setConfirmDialog(null);
              localStorage.removeItem("arondo_token");
              window.location.reload();
            },
          });
        }}
      />

      {/* Main */}
      <main className="main">
        {genView ? (
          <GenView
            ws={wsInstance}
            onViewSubAgentLog={(subSessionId, messageId, isRunningSub) => {
              setGenLogTarget({ sessionId: subSessionId, messageId, isRunning: isRunningSub });
              setActiveLogMsgId(messageId);
              setLogModalOpen(true);
            }}
          />
        ) : selectedProjectId ? (
          (() => {
            const project = projects.find((p) => p.id === selectedProjectId);
            if (!project) return null;
            const projectSessions = sortedSessions.filter(
              (s) => s.projectId === project.id,
            );
            return (
              <ProjectPanel
                project={project}
                projectSessions={projectSessions}
                projectAgentCommands={projectAgentCommands}
                scriptHistory={scriptHistory}
                runners={runners}
                menuOpen={projectMenuOpen}
                menuRef={projectMenuRef}
                onSetMenuOpen={setProjectMenuOpen}
                onBack={handleBackFromProject}
                previousSessionId={previousSessionId}
                onOpenFileBrowser={() => {
                  setFileBrowserTargetPath(undefined);
                  setFileBrowserOpen(true);
                }}
                onOpenShellModal={() => setShellModalOpen(true)}
                onOpenProjectScriptCommand={(command = "") => {
                  setProjectScriptCommand(command);
                  setProjectScriptCommandOpen(true);
                }}
                onSelectProjectScriptFile={handleSelectProjectScriptFile}
                onRunProjectScript={handleRunProjectScript}
                onNewSession={() => {
                  setRepoPath(project.repoPath);
                  setRunnerId(project.runnerId);
                  handleNewSession();
                }}
                onDeleteProject={async () => {
                  const folderName = project.repoPath.split("/").pop() || project.repoPath;
                  let associatedArchivedCount = 0;
                  try {
                    const res = await fetch("/api/sessions/archived");
                    const data: Session[] = await res.json();
                    if (Array.isArray(data)) {
                      associatedArchivedCount = data.filter(
                        (s) => s.projectId === project.id,
                      ).length;
                    }
                  } catch (err) {
                    console.error(err);
                  }
                  const archivedWarning =
                    associatedArchivedCount > 0
                      ? ` This project has ${associatedArchivedCount} archived session${associatedArchivedCount !== 1 ? "s" : ""}; ${associatedArchivedCount !== 1 ? "they" : "it"} will no longer be usable after deletion.`
                      : "";
                  setConfirmDialog({
                    message: `Are you sure you want to delete project "${folderName}"?${archivedWarning}`,
                    onConfirm: async () => {
                      setConfirmDialog(null);
                      try {
                        const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
                        if (res.ok) {
                          setSelectedProjectId(null);
                          loadProjects();
                        } else {
                          const err = await res.json();
                          setApiError({ title: "Delete Project Error", message: err.error || "Failed to delete project" });
                        }
                      } catch (e: any) {
                        setApiError({ title: "Delete Project Error", message: e.message || "Failed to delete project" });
                      }
                    },
                  });
                }}
                onSaveAgentCommand={async (command) => {
                  const res = await fetch(`/api/projects/${project.id}/agent-commands`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(command),
                  });
                  if (!res.ok) {
                    const err = await res.json();
                    setApiError({
                      title: "Project Agent Command Error",
                      message: err.error || "Failed to save project agent command",
                    });
                    throw new Error(err.error || "Failed to save project agent command");
                  }
                  loadProjectAgentCommands();
                  loadAgentCommands();
                }}
                onDeleteAgentCommand={async (command) => {
                  const res = await fetch(
                    `/api/projects/${project.id}/agent-commands?command=${encodeURIComponent(command)}`,
                    { method: "DELETE" },
                  );
                  if (!res.ok) {
                    const err = await res.json();
                    setApiError({
                      title: "Project Agent Command Error",
                      message: err.error || "Failed to delete project agent command",
                    });
                    throw new Error(err.error || "Failed to delete project agent command");
                  }
                  loadProjectAgentCommands();
                  loadAgentCommands();
                }}
                onConfirmDeleteAgentCommand={(command, onConfirm) => {
                  setConfirmDialog({
                    message: `Are you sure you want to delete the project agent command "/${command}"?`,
                    onConfirm: async () => {
                      setConfirmDialog(null);
                      await onConfirm();
                    },
                  });
                }}
                onSelectSession={handleSelectSession}
                onShowDiff={() => setDiffModalOpen(true)}
                onShowCommits={() => setCommitsModalOpen(true)}
                isCheckingGitChanges={isCheckingProjectGitChanges}
                hasGitChanges={hasProjectGitChanges}
                isGitRepo={isProjectGitRepo}
                runningScripts={projectRunningScripts}
                ws={wsInstance}
                onStopScript={handleStopProjectScript}
                onViewLog={(msgId) => {
                  setActiveLogMsgId(msgId);
                  setLogModalOpen(true);
                }}
                onShowCommand={(cmd) => setCommandModalText(cmd)}
              />
            );
          })()
        ) : (
          <SessionView
            selectedSession={selectedSession}
            selectedSessionId={selectedSessionId}
            isNewSession={isNewSession}
            isNewDraft={isNewDraft}
            messages={messages}
            execCards={execCards}
            returnMsgIds={returnMsgIds}
            runners={runners}
            projects={sortedProjectsByRecentSession}
            runnerAgents={runnerAgents}
            runnerId={runnerId}
            agentType={agentType}
            costFirst={costFirst}
            repoPath={repoPath}
            prompt={prompt}
            isAgentRunning={isAgentRunning}
            isRunning={isRunning}
            isArchived={isArchivedSession}
            onUnarchiveSession={() => selectedSessionId && handleUnarchiveSession(selectedSessionId)}
            isDraftSession={isDraftSession}
            isDraftAutoSend={isDraftAutoSend}
            draftTrigger={draftTrigger}
            draftAt={draftAt}
            sendScheduledAt={sendScheduledAt}
            onSetSendScheduledAt={setSendScheduledAt}
            pendingSendTrigger={pendingSendTrigger}
            onSetPendingSendTrigger={setPendingSendTrigger}
            canSubmit={canSubmit}
            isSessionPathMissing={isSessionPathMissing}
            menuOpen={menuOpen}
            scriptSubMenuOpen={scriptSubMenuOpen}
            showCommandMenu={showCommandMenu}
            commandMenuIndex={commandMenuIndex}
            scriptHistory={scriptHistory}
            isCheckingGitChanges={isCheckingGitChanges}
            hasGitChanges={hasGitChanges}
            isGitRepo={isGitRepo}
            runnerDropdownOpen={runnerDropdownOpen}
            agentDropdownOpen={agentDropdownOpen}
            modelDropdownOpen={modelDropdownOpen}
            selectedModel={selectedModel}
            agentModelsConfig={agentModelsConfig}
            menuRef={menuRef}
            runnerSelectRef={runnerSelectRef}
            agentSelectRef={agentSelectRef}
            modelSelectRef={modelSelectRef}
            chatBottomRef={chatBottomRef}
            textareaRef={textareaRef}
            renderMessageContent={renderMessageContent}
            getSendTooltip={getSendTooltip}
            isAgentAvailable={isAgentAvailable}
            onSetMenuOpen={setMenuOpen}
            onSetScriptSubMenuOpen={setScriptSubMenuOpen}
            onSetRunnerId={handleSelectRunner}
            onSetRepoPath={setRepoPath}
            onSetAgentType={(type) => {
              setAgentType(type);
              setSelectedModel("");
            }}
            onSetCostFirst={handleSetCostFirst}
            onSetIsNewDraft={setIsNewDraft}
            onSetDraftTrigger={setDraftTrigger}
            onSetDraftAt={setDraftAt}
            onSetRunnerDropdownOpen={setRunnerDropdownOpen}
            onSetAgentDropdownOpen={setAgentDropdownOpen}
            onSetModelDropdownOpen={setModelDropdownOpen}
            onSetSelectedModel={setSelectedModel}
            onSetFsCurrentPath={setFsCurrentPath}
            onSetFsModalOpen={setFsModalOpen}
            onSetFsRunnerId={setFsRunnerId}
            ws={wsInstance}
            onViewLog={(msgId) => { setActiveLogMsgId(msgId); setLogModalOpen(true); }}
            onShowCommand={(cmd) => setCommandModalText(cmd)}
            onShowPrompt={(prompt) => setPromptModalText(prompt)}
            onStopExecCard={handleStopExecCard}
            onRestartScriptCard={handleRestartScriptCard}
            onRerunCard={handleRerunCard}
            onDeleteScriptCard={handleDeleteScriptCard}
            onSubmit={handleSubmit}
            onSendMessage={handleSendMessage}
            onArchiveSession={handleArchiveSession}
            onTogglePinSession={handleTogglePinSession}
            onSendDraftNow={handleSendDraftNow}
            onToggleDraftTrigger={handleToggleDraftTrigger}
            onCancelTodo={handleCancelTodo}
            onSendTodoNow={handleSendTodoNow}
            onChangeTodoTrigger={handleChangeTodoTrigger}
            onPromptChange={handlePromptChange}
            onKeyDown={handleKeyDown}
            onRunScript={handleRunScript}
            onDeleteSession={handleDeleteSession}
            onOpenShellModal={() => setShellModalOpen(true)}
            onOpenFileBrowser={() => setFileBrowserOpen(true)}
            onShowDiff={() => setDiffModalOpen(true)}
            onShowCommits={() => setCommitsModalOpen(true)}
            onOpenFilePath={(path) => {
              const base = selectedSession?.repoPath ?? repoPath;
              const decoded = safeDecodeURIComponent(path);
              setFileBrowserTargetPath(resolveRepoFilePath(base, decoded));
              setFileBrowserOpen(true);
            }}
            onOpenRenameModal={() => {
              if (selectedSession && selectedSessionId) {
                setRenameModal({ sessionId: selectedSessionId, currentName: selectedSession.name || "Untitled" });
                setRenameInput(selectedSession.name || "Untitled");
              }
            }}
            onGoToProject={() => {
              if (selectedSession?.projectId) handleSelectProject(selectedSession.projectId);
            }}
            agentCommands={agentCommands}
            onNewSession={handleNewSession}
            onNewSessionCommand={handleNewSessionCommand}
            onRenameSessionCommand={handleRenameSessionCommand}
            onExecuteAgentCommand={handleAgentCommand}
            onSelectScriptCommand={handleSelectScriptCommand}
            onTriggerRunFileSelector={handleTriggerRunFileSelector}
            onSwitchAgent={handleSwitchAgent}
            pendingFiles={pendingFiles}
            onSelectFiles={handleSelectFile}
            onRemovePendingFile={handleRemovePendingFile}
          />
        )}
      </main>

      <FilePickerModal
        open={chatFsModalOpen}
        onClose={() => setChatFsModalOpen(false)}
        title="Select File or Directory"
        currentPath={chatFsCurrentPath}
        onChangePath={setChatFsCurrentPath}
        parentPath={chatFsParentPath}
        entries={chatFsEntries}
        loading={chatFsLoading}
        onSelect={handleSelectChatFsItem}
      />

      <FilePickerModal
        open={fsModalOpen}
        onClose={() => setFsModalOpen(false)}
        title="Select Project Directory"
        mode="directory"
        currentPath={fsCurrentPath}
        onChangePath={setFsCurrentPath}
        parentPath={fsParentPath}
        entries={fsDirectories.map((dir) => ({ ...dir, isDir: true }))}
        loading={fsLoading}
        onCreateDirectory={createProjectDirectory}
        onSelect={(path) => {
          setRepoPath(path || fsCurrentPath);
          setFsModalOpen(false);
        }}
      />

      <LogConsoleModal
        open={logModalOpen}
        onClose={() => {
          setLogModalOpen(false);
          setActiveLogMsgId(null);
          setGenLogTarget(null);
        }}
        activeLogMsgId={activeLogMsgId}
        isRunning={Boolean(
          genLogTarget
            ? genLogTarget.isRunning
            : activeLogMsgId && (
                execCards.get(activeLogMsgId)?.returnMsg === null ||
                taskQueue.some((t) => t.messageId === activeLogMsgId && t.status === "running")
              )
        )}
        isScriptLog={isScriptLog || Boolean(taskQueue.some((t) => t.messageId === activeLogMsgId && t.type === "script"))}
        selectedSessionId={genLogTarget ? genLogTarget.sessionId : selectedSessionId}
        projectId={selectedProjectId}
        ws={wsInstance}
      />

      <ShellTerminalModal
        key={selectedSessionId ?? ""}
        open={shellModalOpen}
        onClose={() => setShellModalOpen(false)}
        repoPath={selectedSession?.repoPath ?? selectedProjectForModals?.repoPath}
        runnerId={selectedSession?.runnerId ?? selectedProjectForModals?.runnerId}
        sessionId={selectedSessionId}
        ws={wsInstance}
      />

      <FileBrowserModal
        open={fileBrowserOpen}
        onClose={() => { setFileBrowserOpen(false); setFileBrowserTargetPath(undefined); }}
        runnerId={selectedSession?.runnerId ?? selectedProjectForModals?.runnerId ?? runnerId}
        initialPath={selectedSession?.repoPath ?? selectedProjectForModals?.repoPath ?? "/"}
        initialFilePath={fileBrowserTargetPath}
      />

      <CommitsModal
        open={commitsModalOpen}
        onClose={() => setCommitsModalOpen(false)}
        sessionId={selectedSessionId || undefined}
        projectId={!selectedSessionId ? (selectedProjectId || undefined) : undefined}
        onSelectCommit={(hash) => {
          setSelectedCommitForDiff(hash);
          setDiffModalOpen(true);
        }}
      />

      <DiffModal
        open={diffModalOpen}
        onClose={() => {
          setDiffModalOpen(false);
          setSelectedCommitForDiff(null);
        }}
        sessionId={selectedSessionId || ""}
        projectId={!selectedSessionId ? (selectedProjectId || undefined) : undefined}
        commit={selectedCommitForDiff || undefined}
      />

      <CommandModal
        text={commandModalText}
        onClose={() => setCommandModalText(null)}
      />

      <ProjectScriptCommandModal
        open={projectScriptCommandOpen}
        command={projectScriptCommand}
        onCommandChange={setProjectScriptCommand}
        onClose={() => setProjectScriptCommandOpen(false)}
        onRun={() => handleRunProjectScript()}
        isRunning={isRunningProjectScript}
      />

      <CommandModal
        text={promptModalText}
        title="Prompt"
        onClose={() => setPromptModalText(null)}
      />

      <ToastNotification
        toast={toast}
        onClose={() => setToast(null)}
      />

      <ApiErrorModal
        apiError={apiError}
        onClose={() => setApiError(null)}
      />

      <MessageCompletenessModal open={incompleteMessage} onResolve={resolveIncompleteMessage} />

      <ProjectNotReadyModal
        pendingConfirmation={pendingConfirmation}
        onResolve={resolvePendingConfirmation}
        onCancel={cancelPendingConfirmation}
      />

      <RenameSessionDialog
        renameModal={renameModal}
        onClose={() => setRenameModal(null)}
        renameInput={renameInput}
        onRenameInputChange={setRenameInput}
        onSave={handleRenameSession}
      />

      <ConfirmDialog
        confirmDialog={confirmDialog}
        onClose={() => setConfirmDialog(null)}
      />

      <InfoDialog
        infoDialog={infoDialog}
        onClose={() => setInfoDialog(null)}
      />
    </div>
  );
}
