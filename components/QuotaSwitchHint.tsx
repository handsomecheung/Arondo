"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentModelsConfig } from "@/lib/agentModels";
import SessionAgentSwitchMenu from "@/components/SessionAgentSwitchMenu";

export interface QuotaSwitchAgentProps {
  runnerId: string;
  agentType: string;
  selectedModel?: string;
  config?: AgentModelsConfig | null;
  isAgentAvailable: (command: string) => boolean;
  onSelect: (agent: string, model?: string) => void;
}

export interface QuotaSwitchHintProps {
  message: React.ReactNode;
  agentSwitch?: QuotaSwitchAgentProps;
  onRetry?: () => void;
  retryLabel?: string;
}

export default function QuotaSwitchHint({
  message,
  agentSwitch,
  onRetry,
  retryLabel = "Retry",
}: QuotaSwitchHintProps) {
  const [agentSwitchOpen, setAgentSwitchOpen] = useState(false);
  const [agentSwitchMenuPos, setAgentSwitchMenuPos] = useState<{ top: number; left: number } | null>(null);
  const agentSwitchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!agentSwitchOpen) return;
    function handleClick(e: MouseEvent) {
      if (agentSwitchRef.current && !agentSwitchRef.current.contains(e.target as Node)) {
        setAgentSwitchOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [agentSwitchOpen]);

  return (
    <div className="user-todo-quota-hint" ref={agentSwitchRef}>
      <span className="user-todo-quota-hint-text">{message}</span>
      {onRetry && (
        <button
          type="button"
          className="user-todo-quota-hint-btn"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
        >
          {retryLabel}
        </button>
      )}
      {agentSwitch && (
        <>
          <button
            type="button"
            className="user-todo-quota-hint-btn"
            aria-haspopup="menu"
            aria-expanded={agentSwitchOpen}
            onClick={(e) => {
              e.stopPropagation();
              if (agentSwitchOpen) {
                setAgentSwitchOpen(false);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              const menuWidth = Math.min(260, window.innerWidth - 32);
              const estimatedHeight = 320;
              const below = rect.bottom + 4;
              const top = below + estimatedHeight > window.innerHeight
                ? Math.max(8, rect.top - estimatedHeight - 4)
                : below;
              setAgentSwitchMenuPos({
                top,
                left: Math.min(Math.max(8, rect.left), window.innerWidth - menuWidth - 8),
              });
              setAgentSwitchOpen(true);
            }}
          >
            Switch agent / model
          </button>
          {agentSwitchOpen && agentSwitchMenuPos && (
            <SessionAgentSwitchMenu
              runnerId={agentSwitch.runnerId}
              agentType={agentSwitch.agentType}
              selectedModel={agentSwitch.selectedModel}
              config={agentSwitch.config}
              isAgentAvailable={agentSwitch.isAgentAvailable}
              onSelect={(value, model) => {
                setAgentSwitchOpen(false);
                agentSwitch.onSelect(value, model);
              }}
              position={agentSwitchMenuPos}
            />
          )}
        </>
      )}
    </div>
  );
}
