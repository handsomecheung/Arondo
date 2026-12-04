"use client";

import { useEffect, useRef, useState } from "react";
import { IconMoreVertical, IconSend, IconX, IconClock } from "@/components/Icons";
import { ScheduleDateTimeInputs, defaultScheduleTime } from "@/components/ScheduleDateTimeInputs";
import { useTaskMenuPlacement } from "@/components/useTaskMenuPlacement";
import QuotaSwitchHint, { type QuotaSwitchAgentProps } from "@/components/QuotaSwitchHint";
import type { TodoTrigger, TodoTriggerKind } from "@/types/home";
import { agentTypeLabel } from "@/lib/homeUtils";
import { handleCardDoubleClick } from "@/components/ExecCard";

export type TodoAgentSwitchProps = QuotaSwitchAgentProps;

export interface UserTodoMessageCardProps {
  content: string;
  timestamp?: string;
  trigger?: TodoTrigger;
  status?: string;
  isFollowup?: boolean;
  renderContent?: (content: string) => React.ReactNode;
  onCancel: () => void;
  onSendNow: () => void;
  onChangeTrigger: (trigger: TodoTrigger) => void;
  userName?: string;
  userColor?: string;
  agentSwitch?: TodoAgentSwitchProps;
}

const FIRST_MESSAGE_TRIGGER_OPTIONS: { kind: TodoTriggerKind; label: string; title: string }[] = [
  { kind: "manual", label: "Manual", title: "Send only when I choose" },
  { kind: "codebaseReady", label: "When Clean", title: "Send automatically once no agent is running and the codebase is clean" },
  { kind: "at", label: "Scheduled", title: "Send at a specific date and time" },
];

const FOLLOWUP_TRIGGER_OPTIONS: { kind: TodoTriggerKind; label: string; title: string }[] = [
  { kind: "manual", label: "Manual", title: "Send only when I choose" },
  { kind: "afterSession", label: "After Run", title: "Send automatically once the current run finishes successfully" },
  { kind: "codebaseReady", label: "When Clean", title: "Send automatically once no agent is running and the codebase is clean" },
  { kind: "at", label: "Scheduled", title: "Send at a specific date and time" },
];

function describeStatus(trigger: TodoTrigger | undefined, status: string | undefined): string {
  switch (status) {
    case "triggered":
      return "⏳ Sending…";
    case "done":
      return "✅ Sent";
    case "failed":
      return "❌ Failed to send";
    case "cancelled":
      return "🚫 Cancelled";
    case "expired":
      return "⌛ Expired";
    default:
      return describeTrigger(trigger);
  }
}

function describeTrigger(trigger?: TodoTrigger): string {
  if (!trigger) return "";
  switch (trigger.kind) {
    case "manual":
      return "⏸ Manual — send when ready";
    case "codebaseReady":
      return "⏳ Waiting: codebase ready";
    case "afterSession":
      return "⏳ Waiting for the current run to finish";
    case "quotaAvailable":
      return "⏳ Waiting for quota to free up";
    case "at":
      return trigger.timestamp
        ? `🕒 Scheduled for ${new Date(trigger.timestamp).toLocaleString()}`
        : "🕒 Scheduled";
    default:
      return "";
  }
}

/**
 * UserTodoMessageCard represents a chat message that hasn't been dispatched
 * yet (draft, pending-on-codebase-ready, queued behind a running agent, or
 * waiting for quota) — unified representation for all four "send later"
 * flows, replacing the old scheduled-tasks.json + Session.status="draft".
 */
export default function UserTodoMessageCard({
  content,
  timestamp,
  trigger,
  status,
  isFollowup,
  renderContent,
  onCancel,
  onSendNow,
  onChangeTrigger,
  userName,
  userColor,
  agentSwitch,
}: UserTodoMessageCardProps) {
  const effectiveIsFollowup = isFollowup ?? (trigger?.kind === "afterSession");
  const triggerOptions = effectiveIsFollowup ? FOLLOWUP_TRIGGER_OPTIONS : FIRST_MESSAGE_TRIGGER_OPTIONS;
  const [menuOpen, setMenuOpen] = useState(false);
  const [triggerPickerOpen, setTriggerPickerOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { opensUpward, maxHeight } = useTaskMenuPlacement(menuOpen, menuRef, dropdownRef);

  useEffect(() => {
    if (!menuOpen) return;
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setTriggerPickerOpen(false);
        setScheduleOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [menuOpen]);

  const isPending = !status || status === "pending";
  const isQuotaRetry = trigger?.kind === "at" && trigger.reason === "quotaRetry";
  const switchedAway = !!agentSwitch && !!trigger?.agentType
    && agentSwitch.agentType !== "auto"
    && agentSwitch.agentType !== trigger.agentType;

  const displayName = userName || "User";
  const displayColor = userColor || "#6b7280";

  return (
    <div
      className="exec-card user-message-card user-todo-message-card"
      onDoubleClick={handleCardDoubleClick}
    >
      <div className="exec-card-header">
        <div
          title={displayName}
          style={{
            width: 28,
            height: 28,
            borderRadius: "50%",
            backgroundColor: displayColor,
            color: "#fff",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 12,
            fontWeight: 600,
            flexShrink: 0,
            textTransform: "uppercase",
          }}
        >
          {displayName.charAt(0) || "?"}
        </div>
        <div className="exec-card-info user-message-card-content">
          {renderContent ? renderContent(content) : content}
        </div>
        {isPending && (
          <div className="exec-card-actions">
            <div className="task-menu-container" ref={menuRef}>
              <button
                className="task-menu-btn exec-card-menu-btn"
                aria-expanded={menuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(!menuOpen);
                  setTriggerPickerOpen(false);
                  setScheduleOpen(false);
                }}
                title="More actions"
              >
                <IconMoreVertical />
              </button>
              {menuOpen && !triggerPickerOpen && (
                <div
                  className={`task-menu-dropdown${opensUpward ? " task-menu-dropdown-upward" : ""}`}
                  ref={dropdownRef}
                  style={maxHeight ? { maxHeight } : undefined}
                >
                  <button
                    className="task-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onSendNow();
                    }}
                  >
                    <IconSend />
                    <span>Send Now</span>
                  </button>
                  <button className="task-menu-item" onClick={() => setTriggerPickerOpen(true)}>
                    <IconClock />
                    <span>Change Trigger</span>
                  </button>
                  <button
                    className="task-menu-item danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onCancel();
                    }}
                  >
                    <IconX />
                    <span>Cancel</span>
                  </button>
                </div>
              )}
              {menuOpen && triggerPickerOpen && !scheduleOpen && (
                <div
                  className={`task-menu-dropdown${opensUpward ? " task-menu-dropdown-upward" : ""}`}
                  ref={dropdownRef}
                  style={maxHeight ? { maxHeight } : undefined}
                >
                  {triggerOptions.map((opt) => (
                    <button
                      key={opt.kind}
                      className="task-menu-item"
                      disabled={opt.kind !== "at" && trigger?.kind === opt.kind}
                      title={opt.title}
                      onClick={() => {
                        if (opt.kind === "at") {
                          setScheduleAt(trigger?.kind === "at" && trigger.timestamp ? trigger.timestamp : defaultScheduleTime());
                          setScheduleOpen(true);
                          return;
                        }
                        setMenuOpen(false);
                        setTriggerPickerOpen(false);
                        onChangeTrigger({ kind: opt.kind });
                      }}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}
              {menuOpen && triggerPickerOpen && scheduleOpen && (
                <div
                  className={`task-menu-dropdown schedule-panel-dropdown${opensUpward ? " task-menu-dropdown-upward" : ""}`}
                  ref={dropdownRef}
                  style={maxHeight ? { maxHeight } : undefined}
                >
                  <ScheduleDateTimeInputs value={scheduleAt} onChange={setScheduleAt} />
                  <div className="attach-schedule-panel-actions">
                    <button type="button" onClick={() => setScheduleOpen(false)}>
                      Back
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={!scheduleAt || scheduleAt <= Date.now()}
                      onClick={() => {
                        setMenuOpen(false);
                        setTriggerPickerOpen(false);
                        setScheduleOpen(false);
                        onChangeTrigger({ kind: "at", timestamp: scheduleAt! });
                      }}
                    >
                      Set
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="exec-card-status">{describeStatus(trigger, status)}</div>
      {isPending && isQuotaRetry && (
        <QuotaSwitchHint
          message={(
            <>
              {trigger?.agentType ? `${agentTypeLabel(trigger.agentType)} quota is exhausted.` : "Quota is exhausted."}
              {agentSwitch && (
                <>
                  {" "}
                  {agentSwitch.agentType === "auto"
                    ? "Auto will re-select an agent when the retry runs."
                    : switchedAway
                      ? `This retry will use ${agentTypeLabel(agentSwitch.agentType)}.`
                      : "Switch to another agent or model instead of waiting."}
                </>
              )}
            </>
          )}
          agentSwitch={agentSwitch}
        />
      )}
      {timestamp && <div className="exec-card-time">{timestamp}</div>}
    </div>
  );
}
