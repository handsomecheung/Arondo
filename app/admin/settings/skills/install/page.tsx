"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  SettingsField,
  settingsInputStyle,
  settingsRequest,
} from "@/components/admin/SettingsForm";
import styles from "@/components/admin/SettingsForm.module.css";
import local from "../skills.module.css";
import {
  BUILTIN_SKILLS,
  groupSkillInstallResults,
  skillInstallError,
  skillInstallGroup,
  splitSkillNames,
  type SkillInstallInput,
  type SkillInstallJob,
} from "@/lib/skills";
import type { Runner } from "../../settings-data";
import RunnerSelector, { useRunnerSelection } from "../RunnerSelector";

export default function InstallSkillsPage() {
  const router = useRouter();
  const [runners, setRunners] = useState<Runner[]>([]);
  const [source, setSource] = useState("");
  const [skill, setSkill] = useState("");
  const [replace, setReplace] = useState(false);
  const [jobs, setJobs] = useState<SkillInstallJob[]>([]);
  const [discoveredSkills, setDiscoveredSkills] = useState<
    Array<{ name: string; description: string }>
  >([]);
  const [discovering, setDiscovering] = useState(false);
  const [loading, setLoading] = useState(true);
  const runnerSelection = useRunnerSelection(runners, !loading);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramSource = params.get("source");
    const paramSkill = params.get("skill");
    if (paramSource) setSource(paramSource);
    if (paramSkill) setSkill(paramSkill);
  }, []);

  async function refresh() {
    setError("");
    try {
      const [nextRunners, nextJobs] = await Promise.all([
        settingsRequest<Runner[]>("/api/runners"),
        settingsRequest<SkillInstallJob[]>("/api/skills/install"),
      ]);
      setRunners(nextRunners);
      setJobs(nextJobs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const running = jobs.some((job) =>
    job.results.some((result) => result.status === "running"),
  );
  useEffect(() => {
    if (!running) return;
    let disposed = false;
    const timer = setInterval(() => {
      void settingsRequest<SkillInstallJob[]>("/api/skills/install")
        .then((value) => {
          if (!disposed) setJobs(value);
        })
        .catch((err) => {
          if (!disposed) setError(err.message);
        });
    }, 1500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [running]);

  async function discoverSkills(sourceInput: string) {
    const trimmed = sourceInput.trim();
    if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("-")) {
      setDiscoveredSkills([]);
      return;
    }
    setDiscovering(true);
    try {
      const response = await settingsRequest<{
        skills?: Array<{ name: string; description: string }>;
        error?: string;
      }>(`/api/skills/list?source=${encodeURIComponent(trimmed)}`);
      if (response.skills && response.skills.length > 0) {
        setDiscoveredSkills(response.skills);
        if (!skill.trim() && response.skills.length === 1) {
          setSkill(response.skills[0].name);
        }
      } else {
        setDiscoveredSkills([]);
      }
    } catch {
      setDiscoveredSkills([]);
    } finally {
      setDiscovering(false);
    }
  }

  function toggleSkillSelection(name: string) {
    const current = splitSkillNames(skill);
    if (current.includes(name)) {
      setSkill(current.filter((s) => s !== name).join(", "));
    } else {
      setSkill([...current, name].join(", "));
    }
  }

  function toggleSelectAllDiscovered() {
    const current = splitSkillNames(skill);
    const allDiscovered = discoveredSkills.map((s) => s.name);
    const allSelected = allDiscovered.every((name) => current.includes(name));
    if (allSelected) {
      setSkill(current.filter((name) => !allDiscovered.includes(name)).join(", "));
    } else {
      const combined = Array.from(new Set([...current, ...allDiscovered]));
      setSkill(combined.join(", "));
    }
  }

  const readyRunners = runners.filter(
    (runner) =>
      runner.connected &&
      runnerSelection.selected.has(runner.id) &&
      (!Array.isArray(runner.capabilities) ||
        runner.capabilities.includes("skills.install")),
  );

  async function install() {
    const input: SkillInstallInput = {
      source: source.trim(),
      skill: skill.trim(),
      replace,
    };
    const runnerIds = readyRunners.map((runner) => runner.id);
    const validation = skillInstallError(input);
    if (validation) {
      setError(validation);
      return;
    }
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      const job = await settingsRequest<SkillInstallJob>(
        "/api/skills/install",
        "POST",
        { ...input, runnerIds },
      );
      setJobs((previous) => [job, ...previous]);
      setNotice(
        "Installation started. Results are saved here, so you can leave and return later.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <section className={styles.section}>
        <div className={local.builtins}>
          <h2>Built-in skills</h2>
          <p className={local.hint}>
            Quickly fill in official skills to install across selected runners.
          </p>
          {BUILTIN_SKILLS.map((item) => (
            <div key={item.id} className={local.builtinCard}>
              <div className={local.builtinInfo}>
                <div className={local.builtinTitle}>
                  <strong>{item.name}</strong>
                </div>
                <div className={local.hint}>{item.description}</div>
              </div>
              <button
                type="button"
                disabled={loading || submitting}
                onClick={() => {
                  setSource(item.source);
                  setSkill(item.skill);
                }}
              >
                Use {item.name}
              </button>
            </div>
          ))}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void install();
          }}
        >
          <fieldset className={styles.content} disabled={loading || submitting}>
            <SettingsField label="Skill source">
              <input
                id="skill-source"
                value={source}
                onChange={(event) => {
                  setSource(event.target.value);
                  setDiscoveredSkills([]);
                }}
                onBlur={(event) => {
                  if (event.target.value.trim() && !skill.trim()) {
                    void discoverSkills(event.target.value);
                  }
                }}
                placeholder="owner/repo or Git repository URL"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                required
                style={settingsInputStyle}
              />
            </SettingsField>
            {discovering && (
              <p className={local.hint}>Discovering skills in repository…</p>
            )}
            {!discovering && discoveredSkills.length > 0 && (
              <div className={local.discovery}>
                <div className={local.discoveryHeader}>
                  <span className={local.hint}>
                    Discovered skills in this repository:
                  </span>
                  <button
                    type="button"
                    className={local.selectAllBtn}
                    onClick={toggleSelectAllDiscovered}
                  >
                    {discoveredSkills.every((item) =>
                      splitSkillNames(skill).includes(item.name),
                    )
                      ? "Deselect all"
                      : "Select all"}
                  </button>
                </div>
                <div className={local.discoveryChips}>
                  {discoveredSkills.map((item) => {
                    const selectedSkill = splitSkillNames(skill).includes(
                      item.name,
                    );
                    return (
                      <button
                        key={item.name}
                        type="button"
                        className={`${local.skillChip} ${selectedSkill ? local.skillChipActive : ""}`}
                        onClick={() => toggleSkillSelection(item.name)}
                        title={item.description}
                      >
                        {selectedSkill ? "✓ " : ""}
                        {item.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <RunnerSelector
              runners={runners}
              selected={runnerSelection.selected}
              onToggle={runnerSelection.toggle}
              onSelectOnline={runnerSelection.selectOnline}
              onClear={runnerSelection.clear}
              disabled={submitting || running}
            />
            <SettingsField label="Skill name">
              <input
                value={skill}
                onChange={(event) => setSkill(event.target.value)}
                placeholder="Skill names, e.g. skill-a, skill-b"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                required
                style={settingsInputStyle}
              />
            </SettingsField>
            <p className={local.hint}>
              Installs globally to all agents (Codex / OpenCode / Pi, Claude
              Code, Antigravity CLI) across the selected runners (
              {readyRunners.length} ready). Offline runners cannot be selected. Each
              runner needs Node.js 22.20+, npm, and npx, plus Git.
            </p>
            {!loading && readyRunners.length === 0 && (
              <p className={local.hint}>
                {runners.length === 0
                  ? "No runners registered. Connect a runner to install skills."
                  : "No selected online runners with skill installation support. Select at least one runner."}
              </p>
            )}
            <label className={local.option}>
              <input
                type="checkbox"
                checked={replace}
                onChange={(event) => setReplace(event.target.checked)}
              />
              Replace existing skill
            </label>
            <p className={local.hint}>
              Existing installations are skipped unless replacement is enabled.
              Replacement updates the shared copy and any agent links to it.
            </p>
            <div className={styles.actions}>
              <button
                type="submit"
                disabled={readyRunners.length === 0 || running}
                className={local.install}
              >
                {submitting ? "Starting…" : "Install"}
              </button>
              <button
                type="button"
                onClick={() => router.push("/admin/settings")}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
        {loading && <p role="status">Loading…</p>}
        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert" style={{ color: "var(--error)" }}>
            {error}
          </p>
        )}
      </section>
      <section className={styles.section} aria-label="Installation history">
        <h2>Installation history</h2>
        {!jobs.length && <p>No installations yet.</p>}
        {jobs.map((job) => (
          <article key={job.id} className={local.job}>
            <h3>{job.skill ?? job.skills?.join(", ")}</h3>
            <p className={local.source}>{job.source}</p>
            <p className={local.hint}>
              {new Date(job.createdAt).toLocaleString()}
            </p>
            <ul className={local.results}>
              {groupSkillInstallResults(job.results).map((result) => (
                <li key={`${result.runnerId}:${result.agent}`}>
                  <div className={local.result}>
                    <span>
                      {result.runnerName} ·{" "}
                      {skillInstallGroup(result.agent)?.name ?? result.agent}
                    </span>
                    <strong
                      className={
                        result.status === "failed"
                          ? local.failed
                          : result.status === "success"
                            ? local.success
                            : result.status === "skipped"
                              ? local.hint
                              : ""
                      }
                    >
                      {result.status === "running"
                        ? "Installing…"
                        : result.status === "success"
                          ? "Installed"
                          : result.status === "skipped"
                            ? "Skipped"
                            : "Failed"}
                    </strong>
                  </div>
                  {result.output && (
                    <details>
                      <summary>Installation log</summary>
                      <pre className={local.log}>{result.output}</pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </section>
    </>
  );
}
