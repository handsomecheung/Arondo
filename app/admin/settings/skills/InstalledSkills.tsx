"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import ConfirmDialog from "@/components/modals/ConfirmDialog";
import { settingsRequest } from "@/components/admin/SettingsForm";
import styles from "@/components/admin/SettingsForm.module.css";
import local from "./skills.module.css";
import {
  getMissingSupportedAgents,
  groupMergedSkillsByRepo,
  mergeInstalledSkillsByRunner,
  type InstalledSkill,
  type SkillUninstallRunnerResult,
  type SkillUpdateRunnerResult,
} from "@/lib/skills";
import type { Runner } from "../settings-data";
import RunnerSelector, { useRunnerSelection } from "./RunnerSelector";

interface RunnerSkillsEntry {
  runnerId: string;
  runnerName: string;
  hostname?: string;
  skills: InstalledSkill[];
  raw?: string;
  updatedAt: number;
}

interface RefreshError {
  runner: Runner;
  error: string;
}

interface UninstallError {
  runnerId: string;
  runnerName: string;
  error: string;
}

interface UpdateError {
  runnerId: string;
  runnerName: string;
  error: string;
}

type CoverageFilter = "all" | "complete" | "partial";

export default function InstalledSkills() {
  const [runnerEntries, setRunnerEntries] = useState<
    Record<string, RunnerSkillsEntry>
  >({});
  const [runners, setRunners] = useState<Runner[]>([]);
  const [runnersLoaded, setRunnersLoaded] = useState(false);
  const runnerSelection = useRunnerSelection(runners, runnersLoaded);
  const selectedRunnerIds = runnerSelection.selected;
  const [loadingCache, setLoadingCache] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [uninstallNotice, setUninstallNotice] = useState("");
  const [updateNotice, setUpdateNotice] = useState("");
  const [refreshErrors, setRefreshErrors] = useState<RefreshError[]>([]);
  const [uninstallErrors, setUninstallErrors] = useState<UninstallError[]>([]);
  const [updateErrors, setUpdateErrors] = useState<UpdateError[]>([]);
  const [skillFilter, setSkillFilter] = useState("");
  const [coverageFilter, setCoverageFilter] = useState<CoverageFilter>("all");
  const [expandedRepos, setExpandedRepos] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(
    () => new Set(),
  );
  const [confirmDialog, setConfirmDialog] = useState<{
    message: string;
    onConfirm: () => void;
    title?: string;
    confirmLabel?: string;
    danger?: boolean;
  } | null>(null);
  const generationRef = useRef(0);

  const loadCache = useCallback(async () => {
    setLoadingCache(true);
    setError("");
    try {
      const data = await settingsRequest<{
        cached: boolean;
        updatedAt: number | null;
        runners: RunnerSkillsEntry[];
      }>("/api/skills/installed/cache");
      const nextEntries: Record<string, RunnerSkillsEntry> = {};
      for (const entry of data.runners ?? []) {
        nextEntries[entry.runnerId] = entry;
      }
      setRunnerEntries(nextEntries);
      setLastUpdatedAt(data.updatedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingCache(false);
    }
  }, []);

  useEffect(() => {
    void loadCache();
  }, [loadCache]);

  useEffect(() => {
    let disposed = false;
    settingsRequest<Runner[]>("/api/runners")
      .then((value) => {
        if (!disposed) setRunners(value);
      })
      .catch((err) => {
        if (!disposed) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!disposed) setRunnersLoaded(true);
      });
    return () => {
      disposed = true;
    };
  }, []);

  const querySingleRunner = useCallback(
    async (runner: Runner, generation: number): Promise<void> => {
      try {
        const data = await settingsRequest<{
          runnerId: string;
          runnerName: string;
          hostname?: string;
          skills: InstalledSkill[];
          raw: string;
          updatedAt?: number;
        }>(`/api/skills/installed?runnerId=${encodeURIComponent(runner.id)}`);
        if (generation !== generationRef.current) return;
        const updatedAt = data.updatedAt ?? Date.now();
        setRunnerEntries((prev) => ({
          ...prev,
          [runner.id]: {
            runnerId: data.runnerId,
            runnerName: data.runnerName,
            hostname: data.hostname ?? runner.hostname,
            skills: data.skills,
            raw: data.raw,
            updatedAt,
          },
        }));
        setLastUpdatedAt((prev) => Math.max(prev ?? 0, updatedAt));
        setRefreshErrors((prev) =>
          prev.filter((item) => item.runner.id !== runner.id),
        );
      } catch (err) {
        if (generation !== generationRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        setRefreshErrors((prev) => [
          ...prev.filter((item) => item.runner.id !== runner.id),
          { runner, error: message },
        ]);
      }
    },
    [],
  );

  const refreshAll = useCallback(async () => {
    const generation = ++generationRef.current;
    setRefreshing(true);
    setError("");
    setUninstallNotice("");
    setUpdateNotice("");
    setRefreshErrors([]);
    setUninstallErrors([]);
    setUpdateErrors([]);
    try {
      const latestRunners = await settingsRequest<Runner[]>("/api/runners");
      if (generation !== generationRef.current) return;
      setRunners(latestRunners);

      const targets = latestRunners.filter(
        (runner) =>
          selectedRunnerIds.has(runner.id) &&
          runner.connected &&
          (!Array.isArray(runner.capabilities) ||
            runner.capabilities.includes("skills.list")),
      );

      if (!targets.length) {
        setError(
          latestRunners.length === 0
            ? "No runners registered. Connect a runner to inspect installed skills."
            : "No selected online runners with skill listing support. Select at least one runner.",
        );
        return;
      }

      await Promise.allSettled(
        targets.map((runner) => querySingleRunner(runner, generation)),
      );
    } catch (err) {
      if (generation !== generationRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === generationRef.current) {
        setRefreshing(false);
      }
    }
  }, [querySingleRunner, selectedRunnerIds]);

  const selectedOnlineRunnerIds = useMemo(
    () =>
      runners
        .filter((runner) => runner.connected && selectedRunnerIds.has(runner.id))
        .map((runner) => runner.id),
    [runners, selectedRunnerIds],
  );

  const entryList = useMemo(
    () =>
      Object.values(runnerEntries)
        .filter((entry) => selectedRunnerIds.has(entry.runnerId))
        .sort((a, b) =>
        a.runnerName.localeCompare(b.runnerName, undefined, {
          sensitivity: "base",
        }),
      ),
    [runnerEntries, selectedRunnerIds],
  );

  const mergedSkills = useMemo(
    () => mergeInstalledSkillsByRunner(entryList),
    [entryList],
  );

  const filteredSkills = useMemo(() => {
    const query = skillFilter.trim().toLowerCase();
    return mergedSkills.filter((item) => {
      if (entryList.length > 1) {
        const isComplete = item.occurrences.length >= entryList.length;
        if (coverageFilter === "complete" && !isComplete) return false;
        if (coverageFilter === "partial" && isComplete) return false;
      }
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        Boolean(item.description?.toLowerCase().includes(query)) ||
        item.sources.some((src) => src.toLowerCase().includes(query)) ||
        item.allAgents.some((agent) => agent.toLowerCase().includes(query)) ||
        item.occurrences.some((occ) =>
          occ.runnerName.toLowerCase().includes(query),
        )
      );
    });
  }, [mergedSkills, entryList.length, coverageFilter, skillFilter]);

  const repoGroups = useMemo(
    () => groupMergedSkillsByRepo(filteredSkills),
    [filteredSkills],
  );

  const selectedList = useMemo(
    () =>
      mergedSkills
        .map((item) => item.name)
        .filter((name) => selectedSkills.has(name)),
    [mergedSkills, selectedSkills],
  );

  const allFilteredSelected =
    filteredSkills.length > 0 &&
    filteredSkills.every((item) => selectedSkills.has(item.name));

  function toggleSkillSelection(skillName: string) {
    setSelectedSkills((prev) => {
      const next = new Set(prev);
      if (next.has(skillName)) {
        next.delete(skillName);
      } else {
        next.add(skillName);
      }
      return next;
    });
  }

  function toggleRepoGroup(repo: string) {
    setExpandedRepos((prev) => {
      const next = new Set(prev);
      if (next.has(repo)) {
        next.delete(repo);
      } else {
        next.add(repo);
      }
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelectedSkills((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const item of filteredSkills) next.delete(item.name);
      } else {
        for (const item of filteredSkills) next.add(item.name);
      }
      return next;
    });
  }

  function toggleGroupSelection(skillNames: string[]) {
    const allSelected =
      skillNames.length > 0 &&
      skillNames.every((name) => selectedSkills.has(name));
    setSelectedSkills((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const name of skillNames) next.delete(name);
      } else {
        for (const name of skillNames) next.add(name);
      }
      return next;
    });
  }

  async function performUninstall(skillsToUninstall: string[]) {
    setUninstalling(true);
    setError("");
    setUninstallNotice("");
    setUpdateNotice("");
    setUninstallErrors([]);
    setUpdateErrors([]);
    try {
      const data = await settingsRequest<{
        skills: string[];
        updatedAt: number;
        results: SkillUninstallRunnerResult[];
      }>("/api/skills/uninstall", "POST", {
        skills: skillsToUninstall,
        runnerIds: selectedOnlineRunnerIds,
      });

      const removedLower = new Set(
        skillsToUninstall.map((name) => name.trim().toLowerCase()),
      );
      const succeededIds = new Set(
        data.results
          .filter((result) => result.status === "success")
          .map((result) => result.runnerId),
      );
      const failedResults = data.results.filter(
        (result) => result.status === "failed",
      );

      if (succeededIds.size > 0) {
        setRunnerEntries((prev) => {
          const next = { ...prev };
          for (const runnerId of succeededIds) {
            const entry = next[runnerId];
            if (!entry) continue;
            next[runnerId] = {
              ...entry,
              skills: entry.skills.filter(
                (skill) => !removedLower.has(skill.name.trim().toLowerCase()),
              ),
              updatedAt: data.updatedAt,
            };
          }
          return next;
        });
        setLastUpdatedAt((prev) => Math.max(prev ?? 0, data.updatedAt));
        setSelectedSkills((prev) => {
          const next = new Set(prev);
          for (const name of skillsToUninstall) next.delete(name);
          return next;
        });
      }

      if (failedResults.length > 0) {
        setUninstallErrors(
          failedResults.map((result) => ({
            runnerId: result.runnerId,
            runnerName: result.runnerName,
            error: result.error || "Failed to uninstall skills.",
          })),
        );
      }

      if (succeededIds.size > 0 && failedResults.length === 0) {
        setUninstallNotice(
          `Uninstalled ${skillsToUninstall.length} skill${skillsToUninstall.length === 1 ? "" : "s"} from all agents across ${succeededIds.size} selected runner${succeededIds.size === 1 ? "" : "s"}.`,
        );
      } else if (succeededIds.size > 0) {
        setUninstallNotice(
          `Uninstalled ${skillsToUninstall.length} skill${skillsToUninstall.length === 1 ? "" : "s"} on ${succeededIds.size} runner${succeededIds.size === 1 ? "" : "s"}, but ${failedResults.length} runner${failedResults.length === 1 ? "" : "s"} failed.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUninstalling(false);
    }
  }

  function requestUninstall() {
    if (selectedList.length === 0 || uninstalling) return;
    const preview =
      selectedList.length <= 3
        ? selectedList.join(", ")
        : `${selectedList.slice(0, 3).join(", ")} and ${selectedList.length - 3} more`;
    setConfirmDialog({
      title: selectedList.length === 1 ? "Uninstall Skill" : "Uninstall Skills",
      message: `Uninstall ${selectedList.length} skill${selectedList.length === 1 ? "" : "s"} (${preview}) from all agents across ${selectedOnlineRunnerIds.length} selected runner${selectedOnlineRunnerIds.length === 1 ? "" : "s"}?`,
      confirmLabel: "Uninstall",
      danger: true,
      onConfirm: () => {
        setConfirmDialog(null);
        void performUninstall(selectedList);
      },
    });
  }

  async function performUpdate(
    items: Array<{ name: string; source: string }>,
  ) {
    setUpdating(true);
    setError("");
    setUninstallNotice("");
    setUpdateNotice("");
    setUninstallErrors([]);
    setUpdateErrors([]);
    try {
      const data = await settingsRequest<{
        skills: string[];
        updatedAt: number;
        results: SkillUpdateRunnerResult[];
      }>("/api/skills/update", "POST", {
        skills: items,
        runnerIds: selectedOnlineRunnerIds,
      });

      const succeededIds = new Set(
        data.results
          .filter((result) => result.status === "success")
          .map((result) => result.runnerId),
      );
      const failedResults = data.results.filter(
        (result) => result.status === "failed",
      );

      if (succeededIds.size > 0) {
        await refreshAll();
      }

      if (failedResults.length > 0) {
        setUpdateErrors(
          failedResults.map((result) => ({
            runnerId: result.runnerId,
            runnerName: result.runnerName,
            error: result.error || "Failed to update skills.",
          })),
        );
      }

      if (succeededIds.size > 0 && failedResults.length === 0) {
        setUpdateNotice(
          `Updated ${items.length} skill${items.length === 1 ? "" : "s"} across ${succeededIds.size} selected runner${succeededIds.size === 1 ? "" : "s"}.`,
        );
      } else if (succeededIds.size > 0) {
        setUpdateNotice(
          `Updated ${items.length} skill${items.length === 1 ? "" : "s"} on ${succeededIds.size} runner${succeededIds.size === 1 ? "" : "s"}, but ${failedResults.length} runner${failedResults.length === 1 ? "" : "s"} failed.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdating(false);
    }
  }

  function requestUpdate() {
    if (selectedList.length === 0 || updating) return;
    const selectedItems = mergedSkills.filter((item) =>
      selectedSkills.has(item.name),
    );
    const items = selectedItems.map((item) => ({
      name: item.name,
      source: item.sources[0] ?? item.sourceUrls[0] ?? "",
    }));
    const missingSource = items
      .filter((item) => !item.source)
      .map((item) => item.name);
    if (missingSource.length > 0) {
      setError(
        `Cannot update skill${missingSource.length === 1 ? "" : "s"} without a repository source: ${missingSource.join(", ")}.`,
      );
      return;
    }
    const preview =
      selectedList.length <= 3
        ? selectedList.join(", ")
        : `${selectedList.slice(0, 3).join(", ")} and ${selectedList.length - 3} more`;
    setConfirmDialog({
      title: selectedList.length === 1 ? "Update Skill" : "Update Skills",
      message: `Update ${selectedList.length} skill${selectedList.length === 1 ? "" : "s"} (${preview}) from their repository sources across ${selectedOnlineRunnerIds.length} selected runner${selectedOnlineRunnerIds.length === 1 ? "" : "s"}?`,
      confirmLabel: "Update",
      danger: false,
      onConfirm: () => {
        setConfirmDialog(null);
        void performUpdate(items);
      },
    });
  }

  const rawOutputs = entryList.filter((entry) => Boolean(entry.raw));

  return (
    <section className={styles.section} aria-label="Installed global skills">
      <div className={local.sectionHeaderRow}>
        <div>
          <h2>Installed global skills</h2>
          <p className={local.hint}>
            {lastUpdatedAt
              ? `Cached from ${entryList.length} runner${entryList.length === 1 ? "" : "s"} · Last refreshed ${new Date(lastUpdatedAt).toLocaleString()}`
              : "Loaded from cache. Click Refresh to query the selected runners via npx skills list -g."}
          </p>
        </div>
        <div className={local.headerActions}>
          <button
            type="button"
            onClick={requestUpdate}
            disabled={
              loadingCache ||
              refreshing ||
              uninstalling ||
              updating ||
              selectedOnlineRunnerIds.length === 0 ||
              selectedList.length === 0
            }
          >
            {updating
              ? "Updating…"
              : selectedList.length > 0
                ? `Update (${selectedList.length})`
                : "Update"}
          </button>
          <button
            type="button"
            className={styles.dangerButton}
            onClick={requestUninstall}
            disabled={
              loadingCache ||
              refreshing ||
              uninstalling ||
              updating ||
              selectedOnlineRunnerIds.length === 0 ||
              selectedList.length === 0
            }
          >
            {uninstalling
              ? "Uninstalling…"
              : selectedList.length > 0
                ? `Uninstall (${selectedList.length})`
                : "Uninstall"}
          </button>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={
              loadingCache ||
              refreshing ||
              uninstalling ||
              updating ||
              selectedOnlineRunnerIds.length === 0
            }
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <RunnerSelector
        runners={runners}
        selected={selectedRunnerIds}
        onToggle={runnerSelection.toggle}
        onSelectOnline={runnerSelection.selectOnline}
        onClear={runnerSelection.clear}
        disabled={refreshing || uninstalling || updating}
      />

      {updateNotice && <p role="status">{updateNotice}</p>}
      {uninstallNotice && <p role="status">{uninstallNotice}</p>}

      {error && (
        <p role="alert" style={{ color: "var(--error)" }}>
          {error}
        </p>
      )}

      {updateErrors.length > 0 && (
        <div className={local.errorList}>
          {updateErrors.map((item) => (
            <div key={item.runnerId} className={local.errorItem}>
              <span role="alert" style={{ color: "var(--error)" }}>
                <strong>{item.runnerName}:</strong> {item.error}
              </span>
            </div>
          ))}
        </div>
      )}

      {uninstallErrors.length > 0 && (
        <div className={local.errorList}>
          {uninstallErrors.map((item) => (
            <div key={item.runnerId} className={local.errorItem}>
              <span role="alert" style={{ color: "var(--error)" }}>
                <strong>{item.runnerName}:</strong> {item.error}
              </span>
            </div>
          ))}
        </div>
      )}

      {refreshErrors.length > 0 && (
        <div className={local.errorList}>
          {refreshErrors.map(({ runner, error: runnerError }) => (
            <div key={runner.id} className={local.errorItem}>
              <span role="alert" style={{ color: "var(--error)" }}>
                <strong>{runner.name}:</strong> {runnerError}
              </span>
              <button
                type="button"
                disabled={refreshing}
                onClick={() =>
                  void querySingleRunner(runner, generationRef.current)
                }
              >
                Retry
              </button>
            </div>
          ))}
        </div>
      )}

      {loadingCache && <p role="status">Loading cached skills…</p>}

      {!loadingCache && refreshing && entryList.length === 0 && (
        <p role="status">
          Executing <code>npx skills list -g</code> across the selected runners…
        </p>
      )}

      {!loadingCache && !refreshing && entryList.length === 0 && !error && (
        <p className={local.hint}>
          No cached global skills yet. Click <strong>Refresh</strong> to
          scan the selected runners.
        </p>
      )}

      {entryList.length > 0 && (
        <div className={local.installedContainer}>
          <div className={local.installedToolbar}>
            <div className={local.searchWrapper}>
              <input
                type="search"
                className={local.searchInput}
                placeholder="Filter by skill, description, repo, agent, or runner…"
                value={skillFilter}
                onChange={(e) => setSkillFilter(e.target.value)}
              />
            </div>
            {entryList.length > 1 && (
              <div
                className={local.coverageFilterGroup}
                role="group"
                aria-label="Coverage filter"
              >
                {(
                  [
                    ["all", "All"],
                    ["complete", "All runners"],
                    ["partial", "Partial"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`${local.filterChip} ${coverageFilter === value ? local.filterChipActive : ""}`}
                    onClick={() => setCoverageFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={local.installedSummary}>
            <span className={local.hint}>
              {filteredSkills.length === mergedSkills.length
                ? `${mergedSkills.length} skill${mergedSkills.length === 1 ? "" : "s"} · ${repoGroups.length} repo${repoGroups.length === 1 ? "" : "s"}`
                : `${filteredSkills.length} of ${mergedSkills.length} skills · ${repoGroups.length} repo${repoGroups.length === 1 ? "" : "s"}`}
              {selectedList.length > 0
                ? ` · ${selectedList.length} selected`
                : ""}
            </span>
            {filteredSkills.length > 0 && (
              <div className={local.selectionActions}>
                <button
                  type="button"
                  className={local.selectAllBtn}
                  disabled={uninstalling || updating}
                  onClick={toggleSelectAllVisible}
                >
                  {allFilteredSelected ? "Deselect all" : "Select all"}
                </button>
                {selectedList.length > 0 && (
                  <button
                    type="button"
                    className={local.selectAllBtn}
                    disabled={uninstalling || updating}
                    onClick={() => setSelectedSkills(new Set())}
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>

          {repoGroups.length === 0 ? (
            <p className={local.hint}>
              {mergedSkills.length === 0 ? (
                <>
                  No global skills installed on scanned runners.{" "}
                  <Link
                    href="/admin/settings/skills/install"
                    className={local.installLink}
                  >
                    Install a skill
                  </Link>
                </>
              ) : (
                "No matching skills found."
              )}
            </p>
          ) : (
            <div className={local.repoGroups}>
              {repoGroups.map((group) => {
                const isExpanded =
                  skillFilter.trim().length > 0 ||
                  expandedRepos.has(group.repo);
                const selectedInGroup = group.skills.filter((item) =>
                  selectedSkills.has(item.name),
                ).length;
                const allInGroupSelected =
                  group.skills.length > 0 &&
                  selectedInGroup === group.skills.length;

                return (
                  <div key={group.repo} className={local.repoGroup}>
                    <div
                      className={local.repoGroupSummary}
                      onClick={() => toggleRepoGroup(group.repo)}
                    >
                      <div className={local.repoGroupTitleRow}>
                        <span className={local.repoTitle}>{group.repo}</span>
                        {selectedInGroup > 0 && (
                          <span className={local.repoSelectedBadge}>
                            {selectedInGroup} selected
                          </span>
                        )}
                      </div>
                      <div className={local.repoGroupMeta}>
                        <button
                          type="button"
                          className={local.repoSelectAllBtn}
                          disabled={uninstalling || updating}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleGroupSelection(
                              group.skills.map((item) => item.name),
                            );
                          }}
                        >
                          {allInGroupSelected ? "Deselect all" : "Select all"}
                        </button>
                        <span className={local.repoCountBadge}>
                          {group.skills.length} skill
                          {group.skills.length === 1 ? "" : "s"}
                        </span>
                        <button
                          type="button"
                          className={local.repoToggleBtn}
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? `Collapse ${group.repo}`
                              : `Expand ${group.repo}`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRepoGroup(group.repo);
                          }}
                        >
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.25"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={`${local.repoToggleIcon} ${isExpanded ? local.repoToggleIconExpanded : ""}`}
                            aria-hidden="true"
                          >
                            <polyline points="9 18 15 12 9 6" />
                          </svg>
                          <span>{isExpanded ? "Collapse" : "Expand"}</span>
                        </button>
                      </div>
                    </div>
                    {group.sourceUrl &&
                      /^https?:\/\//i.test(group.sourceUrl) && (
                        <div className={local.repoLinkRow}>
                          <a
                            href={group.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={local.repoLink}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {group.sourceUrl}
                          </a>
                        </div>
                      )}

                    {isExpanded && (
                      <div className={local.repoGroupContent}>
                        <div className={local.skillsGrid}>
                          {group.skills.map((item) => {
                            const presentRunnerIds = new Set(
                              item.occurrences.map((occ) => occ.runnerId),
                            );
                            const missingRunners = entryList.filter(
                              (entry) => !presentRunnerIds.has(entry.runnerId),
                            );
                            const missingAgentsByRunner = item.occurrences
                              .map((occ) => ({
                                runnerName: occ.runnerName,
                                missing: getMissingSupportedAgents(occ.agents),
                              }))
                              .filter((entry) => entry.missing.length > 0);
                            const hasMissing =
                              missingRunners.length > 0 ||
                              missingAgentsByRunner.length > 0;
                            const primarySource = item.sources[0];
                            const installHref = primarySource
                              ? `/admin/settings/skills/install?source=${encodeURIComponent(primarySource)}&skill=${encodeURIComponent(item.name)}`
                              : `/admin/settings/skills/install?skill=${encodeURIComponent(item.name)}`;

                            const isSelected = selectedSkills.has(item.name);

                            return (
                              <article
                                key={item.name}
                                className={`${local.skillItemCard} ${isSelected ? local.skillItemCardSelected : ""}`}
                                onClick={() => {
                                  if (uninstalling || updating) return;
                                  if (window.getSelection()?.toString()) return;
                                  toggleSkillSelection(item.name);
                                }}
                              >
                                <div className={local.skillItemHeader}>
                                  <div className={local.skillItemTitleRow}>
                                    <input
                                      type="checkbox"
                                      className={local.skillCheckbox}
                                      checked={isSelected}
                                      disabled={uninstalling || updating}
                                      aria-label={`Select ${item.name}`}
                                      onChange={() =>
                                        toggleSkillSelection(item.name)
                                      }
                                      onClick={(e) => e.stopPropagation()}
                                    />
                                    <span className={local.skillItemName}>
                                      {item.name}
                                    </span>
                                    {item.sources.length > 1 && (
                                      <span className={local.skillItemSource}>
                                        {item.sources.join(", ")}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                {item.description && (
                                  <p className={local.skillDescription}>
                                    {item.description}
                                  </p>
                                )}

                                {hasMissing && (
                                  <div className={local.missingRow}>
                                    <div className={local.missingDetails}>
                                      {missingRunners.length > 0 && (
                                        <div>
                                          Missing on:{" "}
                                          {missingRunners
                                            .map((r) => r.runnerName)
                                            .join(", ")}
                                        </div>
                                      )}
                                      {missingAgentsByRunner.map((entry) => (
                                        <div key={entry.runnerName}>
                                          {entryList.length > 1
                                            ? `${entry.runnerName} missing agents: `
                                            : "Missing agents: "}
                                          {entry.missing.join(", ")}
                                        </div>
                                      ))}
                                    </div>
                                    <Link
                                      href={installHref}
                                      className={local.installLink}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      Install…
                                    </Link>
                                  </div>
                                )}
                              </article>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {rawOutputs.length > 0 && (
            <details>
              <summary>View raw command output</summary>
              <div className={local.rawGroup}>
                {rawOutputs.map((entry) => (
                  <details key={entry.runnerId}>
                    <summary>
                      {entry.runnerName}
                      {entry.hostname ? ` (${entry.hostname})` : ""}
                    </summary>
                    <pre className={local.log}>{entry.raw}</pre>
                  </details>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      <ConfirmDialog
        confirmDialog={confirmDialog}
        onClose={() => setConfirmDialog(null)}
      />
    </section>
  );
}
