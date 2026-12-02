"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import local from "./skills.module.css";
import type { Runner } from "../settings-data";

/**
 * Tracks which runners the Skills pages act on. Once the runner list has
 * loaded, every online runner is selected by default; later changes are
 * left to the user.
 */
export function useRunnerSelection(runners: Runner[], loaded: boolean) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const initialized = useRef(false);

  useEffect(() => {
    if (!loaded || initialized.current) return;
    initialized.current = true;
    setSelected(
      new Set(runners.filter((runner) => runner.connected).map((r) => r.id)),
    );
  }, [loaded, runners]);

  const toggle = useCallback((runnerId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(runnerId)) next.delete(runnerId);
      else next.add(runnerId);
      return next;
    });
  }, []);

  const selectOnline = useCallback(() => {
    setSelected(
      new Set(runners.filter((runner) => runner.connected).map((r) => r.id)),
    );
  }, [runners]);

  const clear = useCallback(() => setSelected(new Set()), []);

  return { selected, toggle, selectOnline, clear };
}

interface RunnerSelectorProps {
  runners: Runner[];
  selected: Set<string>;
  onToggle: (runnerId: string) => void;
  onSelectOnline: () => void;
  onClear: () => void;
  disabled?: boolean;
}

export default function RunnerSelector({
  runners,
  selected,
  onToggle,
  onSelectOnline,
  onClear,
  disabled,
}: RunnerSelectorProps) {
  const sorted = [...runners].sort(
    (a, b) =>
      Number(b.connected) - Number(a.connected) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  const selectedCount = sorted.filter(
    (runner) => runner.connected && selected.has(runner.id),
  ).length;
  const onlineCount = sorted.filter((runner) => runner.connected).length;

  return (
    <div
      className={local.runnerSelector}
      role="group"
      aria-label="Target runners"
    >
      <div className={local.runnerSelectorHeader}>
        <strong>Runners</strong>
        <span className={local.hint}>
          {selectedCount} of {onlineCount} online selected
        </span>
        <button
          type="button"
          onClick={onSelectOnline}
          disabled={disabled || onlineCount === 0}
        >
          Select all online
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={disabled || selectedCount === 0}
        >
          Clear
        </button>
      </div>
      {sorted.length === 0 ? (
        <p className={local.hint}>No runners registered.</p>
      ) : (
        <div className={local.runnerOptions}>
          {sorted.map((runner) => (
            <label
              key={runner.id}
              className={local.runnerOption}
              title={runner.hostname}
            >
              <input
                type="checkbox"
                checked={runner.connected && selected.has(runner.id)}
                disabled={disabled || !runner.connected}
                onChange={() => onToggle(runner.id)}
              />
              {runner.name}
              {!runner.connected && (
                <span className={local.hint}> (offline)</span>
              )}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
