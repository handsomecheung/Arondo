"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import UserTodoMessageCard from "@/components/UserTodoMessageCard";
import { IconTodoList } from "@/components/Icons";
import type { TodoTrigger } from "@/types/home";

interface TodoMessageSummary {
  id: string;
  sessionId: string;
  sessionName?: string;
  projectName?: string;
  content: string;
  trigger: TodoTrigger;
  createdAt: string | number;
}

interface TodoMessagesButtonProps {
  wsInstance: WebSocket | null;
  onSelectSession: (sessionId: string) => void;
}

function sortTodos(items: TodoMessageSummary[]): TodoMessageSummary[] {
  return [...items].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export default function TodoMessagesButton({
  wsInstance,
  onSelectSession,
}: TodoMessagesButtonProps) {
  const [open, setOpen] = useState(false);
  const [todos, setTodos] = useState<TodoMessageSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadTodos = useCallback(async () => {
    try {
      const res = await fetch("/api/todo-messages");
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data)) setTodos(sortTodos(data));
    } catch (err) {
      console.error("Failed to load to-do messages:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTodos();
    const interval = setInterval(loadTodos, 20000);
    return () => clearInterval(interval);
  }, [loadTodos]);

  useEffect(() => {
    if (!wsInstance) return;
    const handleMessage = (e: MessageEvent) => {
      try {
        const event = JSON.parse(e.data) as { type: string; payload?: { type?: string } };
        if (event.type === "session:deleted") {
          loadTodos();
          return;
        }
        if (
          (event.type === "message:added" || event.type === "message:updated") &&
          event.payload?.type === "user-todo"
        ) {
          loadTodos();
        }
      } catch {
        // ignore parse errors
      }
    };
    wsInstance.addEventListener("message", handleMessage);
    return () => wsInstance.removeEventListener("message", handleMessage);
  }, [wsInstance, loadTodos]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  const handleTodoAction = useCallback(
    async (
      todo: TodoMessageSummary,
      body: { action: "cancel" | "sendNow" | "changeTrigger"; trigger?: TodoTrigger },
    ) => {
      if (body.action === "cancel") {
        setTodos((prev) => prev.filter((item) => item.id !== todo.id));
      }
      setActionError(null);
      try {
        const res = await fetch(`/api/sessions/${todo.sessionId}/todo-messages/${todo.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setActionError(data.error || "Failed to update to-do message");
        }
      } catch (err) {
        console.error("Failed to update to-do message:", err);
        setActionError("Failed to update to-do message");
      }
      await loadTodos();
    },
    [loadTodos],
  );

  const handleOpen = () => {
    setActionError(null);
    setOpen(true);
    void loadTodos();
  };

  return (
    <>
      <div className="task-queue-wrapper">
        <button
          type="button"
          className="task-queue-btn"
          title="To-Do Messages"
          aria-label="View to-do messages across all sessions"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={handleOpen}
        >
          <IconTodoList />
          {todos.length > 0 && (
            <span className="todo-messages-badge">{todos.length > 99 ? "99+" : todos.length}</span>
          )}
        </button>
      </div>

      {open && typeof document !== "undefined" && createPortal(
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div
            className="modal todo-messages-modal"
            role="dialog"
            aria-modal="true"
            aria-label="To-Do Messages"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <div className="modal-title">To-Do Messages</div>
                <div className="todo-messages-subtitle">
                  {todos.length} pending across all sessions
                </div>
              </div>
            </div>
            <div className="modal-body todo-messages-modal-body">
              {actionError && <div className="todo-messages-error">{actionError}</div>}
              {loading ? (
                <div className="todo-messages-empty">Loading…</div>
              ) : todos.length === 0 ? (
                <div className="todo-messages-empty">No pending to-do messages.</div>
              ) : (
                todos.map((todo) => (
                  <div key={todo.id} className="todo-messages-item">
                    <div className="todo-messages-item-header">
                      <div className="todo-messages-item-title">
                        {todo.projectName && (
                          <span className="todo-messages-project-badge" title={todo.projectName}>
                            {todo.projectName}
                          </span>
                        )}
                        <button
                          type="button"
                          className="todo-messages-session-btn"
                          onClick={() => {
                            setOpen(false);
                            onSelectSession(todo.sessionId);
                          }}
                          title="Open session"
                        >
                          {todo.sessionName || "Untitled session"}
                        </button>
                      </div>
                      <span className="todo-messages-item-time">
                        {new Date(todo.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <UserTodoMessageCard
                      content={todo.content}
                      trigger={todo.trigger}
                      status="pending"
                      onCancel={() => handleTodoAction(todo, { action: "cancel" })}
                      onSendNow={() => handleTodoAction(todo, { action: "sendNow" })}
                      onChangeTrigger={(trigger) =>
                        handleTodoAction(todo, { action: "changeTrigger", trigger })
                      }
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
