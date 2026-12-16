"use client";

import { useState } from "react";
import {
  DEFAULT_COST_MODEL_LINES,
  parseCostModelLines,
  validateCostModelLines,
  type FreeModelQuotaStatus,
} from "@/lib/costModels";
import styles from "@/components/admin/SettingsForm.module.css";

interface CostModelsSectionProps {
  initialLines: string[];
  initialAutoRefresh: boolean;
  initialLastRefreshedAt?: string;
  initialLastRefreshError?: string;
  googleConfigured: boolean;
  initialFreeModelQuota?: FreeModelQuotaStatus[];
}

export default function CostModelsSection({
  initialLines,
  initialAutoRefresh,
  initialLastRefreshedAt,
  initialLastRefreshError,
  googleConfigured,
  initialFreeModelQuota = [],
}: CostModelsSectionProps) {
  const [text, setText] = useState(() => initialLines.join("\n"));
  const [autoRefresh, setAutoRefresh] = useState(initialAutoRefresh);
  const [manuallyEdited, setManuallyEdited] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(initialLastRefreshedAt);
  const [freeModelQuota, setFreeModelQuota] = useState(initialFreeModelQuota);
  const [refreshError, setRefreshError] = useState(initialLastRefreshError ?? "");
  const [saveError, setSaveError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleTextChange = (next: string) => {
    setText(next);
    setManuallyEdited(true);
    setAutoRefresh(false);
    setSaveMessage("");
    setSaveError("");
  };

  const handleSave = async () => {
    setSaveError("");
    setSaveMessage("");
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const validationErr = validateCostModelLines(lines);
    if (validationErr) {
      setSaveError(validationErr);
      return;
    }

    setSaving(true);
    try {
      const nextAutoRefresh = manuallyEdited ? false : autoRefresh;
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          costModels: lines,
          costModelsAutoRefresh: nextAutoRefresh,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSaveError(data.error || "Failed to save cost models");
        return;
      }
      setAutoRefresh(Boolean(data.costModelsAutoRefresh));
      if (Array.isArray(data.costModelsFreeQuota)) {
        setFreeModelQuota(data.costModelsFreeQuota);
      }
      setManuallyEdited(false);
      setSaveMessage(
        nextAutoRefresh
          ? "Saved cost-ordered model list."
          : "Saved cost-ordered model list (auto-refresh turned off after manual edit).",
      );
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save cost models");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAutoRefresh = async (checked: boolean) => {
    setSaveError("");
    setSaveMessage("");
    setAutoRefresh(checked);
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ costModelsAutoRefresh: checked }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAutoRefresh(!checked);
        setSaveError(data.error || "Failed to update auto-refresh setting");
        return;
      }
      if (Array.isArray(data.costModelsFreeQuota)) {
        setFreeModelQuota(data.costModelsFreeQuota);
      }
      setSaveMessage(checked ? "Daily auto-refresh enabled." : "Daily auto-refresh stopped.");
    } catch (err) {
      setAutoRefresh(!checked);
      setSaveError(err instanceof Error ? err.message : "Failed to update auto-refresh setting");
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshNow = async () => {
    setRefreshError("");
    setSaveMessage("");
    setRefreshing(true);
    try {
      const res = await fetch("/api/settings/cost-models/refresh", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRefreshError(data.error || "Failed to refresh cost models");
        return;
      }
      if (Array.isArray(data.lines)) {
        setText(data.lines.join("\n"));
        setManuallyEdited(false);
      }
      setLastRefreshedAt(data.lastRefreshedAt);
      setSaveMessage("Refreshed cost-ordered model list via Gemini.");
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : "Failed to refresh cost models");
    } finally {
      setRefreshing(false);
    }
  };

  const secondaryButtonStyle = (disabled: boolean) => ({
    padding: "6px 12px",
    fontSize: 12,
    fontWeight: 600,
    borderRadius: "var(--radius-sm)",
    border: "1px solid var(--border)",
    background: "var(--bg-elevated)",
    color: "var(--text-primary)",
    cursor: disabled ? "default" : "pointer",
    opacity: disabled ? 0.5 : 1,
  });

  const hasFreeModels = parseCostModelLines(
    text.split("\n").map((line) => line.trim()).filter(Boolean),
  ).some((entry) => entry.cost === 0);

  const primaryButtonStyle = (disabled: boolean) => ({
    padding: "9px 18px",
    fontSize: 13,
    fontWeight: 600,
    borderRadius: "var(--radius-sm)",
    border: "1px solid var(--accent)",
    background: "var(--accent)",
    color: "#fff",
    cursor: disabled ? "default" : "pointer",
    opacity: disabled ? 0.5 : 1,
  });

  return (
    <section
      style={{
        marginTop: 28,
        paddingTop: 24,
        borderTop: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch", gap: 8 }}>
        <div>
          <h3 style={{ fontSize: 15, fontWeight: 600, margin: 0, color: "var(--text-primary)" }}>
            Cost-First Model Ranking (--cost-first)
          </h3>
          <p className={styles.hint} style={{ margin: "4px 0 0" }}>
            Ordered from lowest cost (0 = free) to highest. Auto-refresh requires{" "}
            <code>GOOGLE_GENERATIVE_AI_API_KEY</code> (Gemini API Key) to be configured; otherwise, only manual editing is available. Editing manually turns off daily auto-refresh.
          </p>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 8,
            maxWidth: "100%",
          }}
        >
          {hasFreeModels && freeModelQuota.length > 0 && (
            <div
              role="status"
              aria-live="polite"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-start",
                flexWrap: "wrap",
                gap: 8,
                fontSize: 13,
                color: "var(--text-primary)",
              }}
            >
              <span style={{ fontWeight: 600 }}>Free models quota:</span>
              {freeModelQuota.map((runner) => (
                <span
                  key={runner.runnerId}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "2px 8px",
                    borderRadius: 999,
                    border: "1px solid var(--border)",
                    background: "var(--bg-elevated)",
                    fontSize: 12,
                    color: runner.exhausted
                      ? "var(--danger, #f87171)"
                      : "var(--success, #4ade80)",
                  }}
                >
                  <span>{runner.runnerName}</span>
                  <span>
                    {runner.exhausted
                      ? runner.resetsAt
                        ? `exhausted until ${new Date(runner.resetsAt).toLocaleString()}`
                        : "exhausted"
                      : "available"}
                  </span>
                </span>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-start" }}>
            <button
              type="button"
              style={secondaryButtonStyle(saving || refreshing)}
              onClick={() => handleTextChange(DEFAULT_COST_MODEL_LINES.join("\n"))}
              disabled={saving || refreshing}
            >
              Reset Defaults
            </button>
            <button
              type="button"
              style={secondaryButtonStyle(!googleConfigured || refreshing || saving)}
              onClick={handleRefreshNow}
              disabled={!googleConfigured || refreshing || saving}
              title={googleConfigured ? "Refresh pricing via Gemini (5-minute cooldown)" : "Configure GOOGLE_GENERATIVE_AI_API_KEY in Automodel settings"}
            >
              {refreshing ? "Refreshing…" : "Refresh Now"}
            </button>
          </div>
        </div>
      </div>

      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={autoRefresh}
          disabled={!googleConfigured || saving || refreshing}
          onChange={(e) => handleToggleAutoRefresh(e.target.checked)}
        />
        <span>
          Auto-refresh daily via Gemini
          {!googleConfigured ? " (requires GOOGLE_GENERATIVE_AI_API_KEY)" : ""}
        </span>
      </label>

      {lastRefreshedAt && (
        <p className={styles.hint} style={{ margin: 0 }}>
          Last refreshed: {new Date(lastRefreshedAt).toLocaleString()}
        </p>
      )}
      {refreshError && (
        <p role="alert" style={{ color: "var(--danger, #f87171)", fontSize: 13, margin: 0 }}>
          {refreshError}
        </p>
      )}

      <textarea
        value={text}
        onChange={(e) => handleTextChange(e.target.value)}
        rows={12}
        spellCheck={false}
        style={{
          width: "100%",
          fontFamily: "monospace",
          fontSize: 12,
          padding: 10,
          borderRadius: 6,
          border: "1px solid var(--border-subtle, rgba(255,255,255,0.15))",
          background: "var(--bg-secondary, rgba(0,0,0,0.2))",
          color: "var(--text-primary)",
        }}
      />

      {saveError && (
        <p role="alert" style={{ color: "var(--danger, #f87171)", fontSize: 13, margin: 0 }}>
          {saveError}
        </p>
      )}
      {saveMessage && (
        <p role="status" style={{ color: "var(--success, #4ade80)", fontSize: 13, margin: 0 }}>
          {saveMessage}
        </p>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          style={primaryButtonStyle(saving || refreshing)}
          onClick={handleSave}
          disabled={saving || refreshing}
        >
          {saving ? "Saving…" : "Save Cost Models"}
        </button>
      </div>
    </section>
  );
}
