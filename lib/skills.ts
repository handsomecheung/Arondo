export const SKILLS_CLI_VERSION = "latest";

export const SKILL_AGENTS = [
  { binary: "codex", id: "codex", name: "Codex" },
  { binary: "claude", id: "claude-code", name: "Claude Code" },
  { binary: "opencode", id: "opencode", name: "OpenCode" },
  { binary: "agy", id: "antigravity-cli", name: "Antigravity CLI" },
  { binary: "pi", id: "pi", name: "Pi" },
] as const;

export const SKILL_INSTALL_GROUPS = [
  {
    id: "shared",
    name: "Codex / OpenCode / Pi",
    agents: ["codex", "opencode", "pi"],
  },
  { id: "claude-code", name: "Claude Code", agents: ["claude-code"] },
  {
    id: "antigravity-cli",
    name: "Antigravity CLI",
    agents: ["antigravity-cli"],
  },
];

export const BUILTIN_SKILLS = [
  {
    id: "arondo-cli",
    name: "arondo-cli",
    source: "handsomecheung/arondo",
    skill: "arondo-cli",
    description: "Delegate tasks, run Jev System One decisions, and inspect runner status.",
  },
] as const;

export function skillInstallGroup(agent: string) {
  return SKILL_INSTALL_GROUPS.find((group) => group.agents.includes(agent));
}

export function uniqueSkillInstallAgents(agents: string[]) {
  const groups = new Set<string>();
  return agents.filter((agent) => {
    const group = skillInstallGroup(agent)?.id ?? agent;
    if (groups.has(group)) return false;
    groups.add(group);
    return true;
  });
}

export interface SkillTarget {
  runnerId: string;
  agents: string[];
}

export interface SkillInstallInput {
  source: string;
  skill?: string;
  skills?: string[];
  replace: boolean;
  targets?: SkillTarget[];
}

export interface SkillInstallResult {
  runnerId: string;
  runnerName: string;
  agent: string;
  status: "running" | "success" | "skipped" | "failed";
  output: string;
}

export interface SkillInstallJob extends SkillInstallInput {
  id: string;
  createdAt: number;
  results: SkillInstallResult[];
}

export interface SkillUninstallInput {
  skills: string[];
}

export interface SkillUninstallRunnerResult {
  runnerId: string;
  runnerName: string;
  status: "success" | "failed";
  output?: string;
  error?: string;
}

export interface SkillUpdateItem {
  name: string;
  source: string;
}

export interface SkillUpdateRunnerResult {
  runnerId: string;
  runnerName: string;
  status: "success" | "failed";
  output?: string;
  error?: string;
}

export interface InstalledSkill {
  name: string;
  path: string;
  description?: string;
  scope?: string;
  agents?: string[];
  source?: string;
  sourceUrl?: string;
  sourceType?: string;
  renamedFrom?: string | null;
  status?: string;
}

export interface RunnerSkillOccurrence {
  runnerId: string;
  runnerName: string;
  hostname?: string;
  path: string;
  description?: string;
  agents: string[];
  source?: string;
  sourceUrl?: string;
  sourceType?: string;
  status?: string;
}

export interface MergedInstalledSkill {
  name: string;
  description?: string;
  sources: string[];
  sourceUrls: string[];
  allAgents: string[];
  occurrences: RunnerSkillOccurrence[];
}

export function mergeInstalledSkillsByRunner(
  entries: Array<{
    runnerId: string;
    runnerName: string;
    hostname?: string;
    skills: InstalledSkill[];
  }>,
): MergedInstalledSkill[] {
  const byName = new Map<
    string,
    {
      name: string;
      description?: string;
      sources: Set<string>;
      sourceUrls: Set<string>;
      allAgents: Set<string>;
      occurrences: RunnerSkillOccurrence[];
    }
  >();

  for (const entry of entries) {
    for (const skill of entry.skills) {
      const name = skill.name.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      let merged = byName.get(key);
      if (!merged) {
        merged = {
          name,
          sources: new Set(),
          sourceUrls: new Set(),
          allAgents: new Set(),
          occurrences: [],
        };
        byName.set(key, merged);
      }
      const description = skill.description?.trim() || undefined;
      if (!merged.description && description) {
        merged.description = description;
      }
      if (skill.source) merged.sources.add(skill.source);
      if (skill.sourceUrl) merged.sourceUrls.add(skill.sourceUrl);
      const agents = Array.isArray(skill.agents)
        ? Array.from(new Set(skill.agents.filter(Boolean)))
        : [];
      for (const agent of agents) merged.allAgents.add(agent);
      merged.occurrences.push({
        runnerId: entry.runnerId,
        runnerName: entry.runnerName,
        hostname: entry.hostname,
        path: skill.path,
        description,
        agents,
        source: skill.source,
        sourceUrl: skill.sourceUrl,
        sourceType: skill.sourceType,
        status: skill.status,
      });
    }
  }

  return Array.from(byName.values())
    .map((item) => ({
      name: item.name,
      description: item.description,
      sources: Array.from(item.sources),
      sourceUrls: Array.from(item.sourceUrls),
      allAgents: Array.from(item.allAgents).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      ),
      occurrences: item.occurrences,
    }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}

export const LOCAL_SKILL_REPO_LABEL = "Local / Unlinked";

export const SUPPORTED_SKILL_AGENT_MATCHERS = [
  {
    label: "Antigravity CLI",
    aliases: ["antigravity cli", "antigravity-cli"],
  },
  { label: "Codex", aliases: ["codex"] },
  { label: "Claude Code", aliases: ["claude code", "claude-code"] },
  { label: "OpenCode", aliases: ["opencode"] },
  { label: "Pi", aliases: ["pi"] },
] as const;

export function getMissingSupportedAgents(installedAgents: string[]): string[] {
  const normalized = new Set(
    installedAgents.map((a) => a.trim().toLowerCase()).filter(Boolean),
  );
  return SUPPORTED_SKILL_AGENT_MATCHERS.filter(
    (item) => !item.aliases.some((alias) => normalized.has(alias)),
  ).map((item) => item.label);
}

export interface RepoSkillGroup {
  repo: string;
  sourceUrl?: string;
  skills: MergedInstalledSkill[];
}

export function groupMergedSkillsByRepo(
  skills: MergedInstalledSkill[],
): RepoSkillGroup[] {
  const byRepo = new Map<
    string,
    { repo: string; sourceUrl?: string; isLocal: boolean; skills: MergedInstalledSkill[] }
  >();

  for (const skill of skills) {
    const rawRepo = skill.sources[0]?.trim() || skill.sourceUrls[0]?.trim() || "";
    const isLocal = !rawRepo;
    const repo = isLocal ? LOCAL_SKILL_REPO_LABEL : rawRepo;
    const key = isLocal ? "__local__" : rawRepo.toLowerCase();

    let group = byRepo.get(key);
    if (!group) {
      group = {
        repo,
        sourceUrl: skill.sourceUrls[0],
        isLocal,
        skills: [],
      };
      byRepo.set(key, group);
    } else if (!group.sourceUrl && skill.sourceUrls[0]) {
      group.sourceUrl = skill.sourceUrls[0];
    }
    group.skills.push(skill);
  }

  return Array.from(byRepo.values())
    .sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? 1 : -1;
      return a.repo.localeCompare(b.repo, undefined, { sensitivity: "base" });
    })
    .map(({ repo, sourceUrl, skills: groupSkills }) => ({
      repo,
      sourceUrl,
      skills: groupSkills,
    }));
}

export function groupSkillInstallResults(results: SkillInstallResult[]) {
  const groups = new Map<string, SkillInstallResult>();
  const priority = { skipped: 0, success: 1, failed: 2, running: 3 };
  for (const result of results) {
    const key = `${result.runnerId}:${skillInstallGroup(result.agent)?.id ?? result.agent}`;
    const previous = groups.get(key);
    if (!previous) {
      groups.set(key, { ...result });
    } else {
      if (priority[result.status] > priority[previous.status])
        previous.status = result.status;
      if (result.output && !previous.output.includes(result.output))
        previous.output += `\n${result.output}`;
    }
  }
  return [...groups.values()];
}

export function isGitHubOrGitSource(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.startsWith("/") || /[\x00-\x1f]/.test(trimmed)) {
    return false;
  }
  return true;
}

export function parseSkillsListOutput(output: string): Array<{ name: string; description: string }> {
  const clean = output.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r/g, "");
  const marker = "Available Skills";
  const idx = clean.indexOf(marker);
  if (idx === -1) return [];
  const lines = clean.slice(idx + marker.length).split("\n");
  const skills: Array<{ name: string; description: string }> = [];
  let current: { name: string; description: string } | null = null;
  for (const line of lines) {
    const trimmed = line.replace(/^[│\s]+/, "").trimEnd();
    if (!trimmed || trimmed.startsWith("Use --skill") || trimmed.startsWith("└")) continue;
    const matchName = line.match(/^[│\s]{2,6}([a-zA-Z0-9][a-zA-Z0-9._-]*)\s*$/);
    if (matchName && !trimmed.includes(" ")) {
      if (current) skills.push(current);
      current = { name: matchName[1], description: "" };
    } else if (current) {
      if (current.description) current.description += " " + trimmed;
      else current.description = trimmed;
    }
  }
  if (current) skills.push(current);
  return skills;
}

export function splitSkillNames(skillInput: string | string[]): string[] {
  if (Array.isArray(skillInput)) {
    return Array.from(new Set(skillInput.map((s) => s.trim()).filter(Boolean)));
  }
  if (!skillInput || typeof skillInput !== "string") return [];
  const parts = skillInput
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set(parts));
}

export function isSkillNameValid(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(name);
}

export function skillInstallError(
  input: SkillInstallInput,
): string | undefined {
  if (
    typeof input.source !== "string" ||
    !input.source.trim() ||
    input.source.length > 2048 ||
    /[\x00-\x1f]/.test(input.source) ||
    input.source.trim().startsWith("-") ||
    input.source.trim().startsWith("/")
  ) {
    return "Enter a repository URL or owner/repo (e.g. handsomecheung/arondo).";
  }
  const skills = input.skills
    ? splitSkillNames(input.skills)
    : splitSkillNames(input.skill ?? "");
  if (skills.length === 0 || skills.some((name) => !isSkillNameValid(name))) {
    return "Enter valid skill name(s) from SKILL.md (letters, numbers, dots, underscores, or hyphens).";
  }
  if (typeof input.replace !== "boolean") {
    return "Invalid replacement option.";
  }
}

export function parseRunnerIdsInput(
  input: unknown,
): { runnerIds: string[] | undefined } | { error: string } {
  const raw = (input as { runnerIds?: unknown } | null)?.runnerIds;
  if (raw === undefined) return { runnerIds: undefined };
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > 500 ||
    raw.some((id) => typeof id !== "string" || !id.trim())
  ) {
    return { error: "Select at least one runner." };
  }
  return { runnerIds: Array.from(new Set(raw.map((id: string) => id.trim()))) };
}

export function parseSkillUpdateInput(
  input: unknown,
): { skills: SkillUpdateItem[] } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Invalid update request." };
  }
  const rawSkills = (input as { skills?: unknown }).skills;
  if (
    !Array.isArray(rawSkills) ||
    rawSkills.length === 0 ||
    rawSkills.length > 500
  ) {
    return { error: "Select at least one skill to update." };
  }
  const invalidSkillError =
    "Enter valid skill name(s) from SKILL.md (letters, numbers, dots, underscores, or hyphens).";
  const invalidSourceError =
    "Selected skills must have a repository source (owner/repo or Git URL) to update.";
  const seen = new Set<string>();
  const skills: SkillUpdateItem[] = [];
  for (const raw of rawSkills) {
    if (!raw || typeof raw !== "object") return { error: invalidSkillError };
    const name =
      typeof (raw as { name?: unknown }).name === "string"
        ? (raw as { name: string }).name.trim()
        : "";
    const source =
      typeof (raw as { source?: unknown }).source === "string"
        ? (raw as { source: string }).source.trim()
        : "";
    if (!isSkillNameValid(name)) return { error: invalidSkillError };
    if (
      !source ||
      source.length > 2048 ||
      /[\x00-\x1f]/.test(source) ||
      source.startsWith("-") ||
      source.startsWith("/")
    ) {
      return { error: invalidSourceError };
    }
    const key = `${name.toLowerCase()}\u0000${source.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push({ name, source });
  }
  if (skills.length === 0) {
    return { error: "Select at least one skill to update." };
  }
  return { skills };
}

export function parseSkillUninstallInput(
  input: unknown,
): { skills: string[] } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Invalid uninstallation request." };
  }
  const rawSkills = (input as { skills?: unknown }).skills;
  if (
    !Array.isArray(rawSkills) ||
    rawSkills.length === 0 ||
    rawSkills.length > 500
  ) {
    return { error: "Select at least one skill to uninstall." };
  }
  const seen = new Set<string>();
  const skills: string[] = [];
  for (const raw of rawSkills) {
    if (typeof raw !== "string") {
      return {
        error:
          "Enter valid skill name(s) from SKILL.md (letters, numbers, dots, underscores, or hyphens).",
      };
    }
    const trimmed = raw.trim();
    if (!isSkillNameValid(trimmed)) {
      return {
        error:
          "Enter valid skill name(s) from SKILL.md (letters, numbers, dots, underscores, or hyphens).",
      };
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push(trimmed);
  }
  if (skills.length === 0) {
    return { error: "Select at least one skill to uninstall." };
  }
  return { skills };
}
