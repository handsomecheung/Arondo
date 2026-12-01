"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { settingsRequest } from "@/components/admin/SettingsForm";
import styles from "@/components/admin/SettingsForm.module.css";
import local from "./skills.module.css";
import {
  getMissingSupportedAgents,
  groupMergedSkillsByRepo,
  mergeInstalledSkillsByRunner,
  type InstalledSkill,
} from "@/lib/skills";
import type { Runner } from "../settings-data";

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

type CoverageFilter = "all" | "complete" | "partial";

export default function InstalledSkills() {
  const [runnerEntries, setRunnerEntries] = useState<
    Record<string, RunnerSkillsEntry>
  >({});
  const [loadingCache, setLoadingCache] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [refreshErrors, setRefreshErrors] = useState<RefreshError[]>([]);
  const [skillFilter, setSkillFilter] = useState("");
  const [coverageFilter, setCoverageFilter] = useState<CoverageFilter>("all");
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
    setRefreshErrors([]);
    try {
      const runners = await settingsRequest<Runner[]>("/api/runners");
      if (generation !== generationRef.current) return;

      const targets = runners.filter(
        (runner) =>
          runner.connected &&
          (!Array.isArray(runner.capabilities) ||
            runner.capabilities.includes("skills.list")),
      );

      if (!targets.length) {
        setError(
          runners.length === 0
            ? "No runners registered. Connect a runner to inspect installed skills."
            : "No connected runners with skill listing support are available.",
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
  }, [querySingleRunner]);

  const entryList = useMemo(
    () =>
      Object.values(runnerEntries).sort((a, b) =>
        a.runnerName.localeCompare(b.runnerName, undefined, {
          sensitivity: "base",
        }),
      ),
    [runnerEntries],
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

  const rawOutputs = entryList.filter((entry) => Boolean(entry.raw));

  return (
    <section className={styles.section} aria-label="Installed global skills">
      <div className={local.sectionHeaderRow}>
        <div>
          <h2>Installed global skills</h2>
          <p className={local.hint}>
            {lastUpdatedAt
              ? `Cached from ${entryList.length} runner${entryList.length === 1 ? "" : "s"} · Last refreshed ${new Date(lastUpdatedAt).toLocaleString()}`
              : "Loaded from cache. Click Refresh all to query connected runners via npx skills list -g."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshAll()}
          disabled={loadingCache || refreshing}
        >
          {refreshing ? "Refreshing…" : "Refresh all"}
        </button>
      </div>

      {error && (
        <p role="alert" style={{ color: "var(--error)" }}>
          {error}
        </p>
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
          Executing <code>npx skills list -g</code> across connected runners…
        </p>
      )}

      {!loadingCache && !refreshing && entryList.length === 0 && !error && (
        <p className={local.hint}>
          No cached global skills yet. Click <strong>Refresh all</strong> to
          scan connected runners.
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
            </span>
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
              {repoGroups.map((group) => (
                <details key={group.repo} open className={local.repoGroup}>
                  <summary className={local.repoGroupSummary}>
                    <div className={local.repoGroupTitleRow}>
                      <span className={local.repoTitle}>{group.repo}</span>
                      {group.sourceUrl &&
                        /^https?:\/\//i.test(group.sourceUrl) && (
                          <a
                            href={group.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={local.repoLink}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {group.sourceUrl}
                          </a>
                        )}
                    </div>
                    <span className={local.repoCountBadge}>
                      {group.skills.length} skill
                      {group.skills.length === 1 ? "" : "s"}
                    </span>
                  </summary>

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

                        return (
                          <article
                            key={item.name}
                            className={local.skillItemCard}
                          >
                            <div className={local.skillItemHeader}>
                              <div className={local.skillItemTitleRow}>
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
                </details>
              ))}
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
    </section>
  );
}
