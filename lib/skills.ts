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

export function availableSkillInstallGroups(binaries: string[] = []) {
  return SKILL_INSTALL_GROUPS.flatMap((group) => {
    const agent = SKILL_AGENTS.find(
      (candidate) =>
        group.agents.includes(candidate.id) &&
        binaries.includes(candidate.binary),
    );
    return agent ? [{ ...group, agent: agent.id }] : [];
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
  targets: SkillTarget[];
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
  if (
    typeof input.replace !== "boolean" ||
    !Array.isArray(input.targets) ||
    input.targets.length < 1 ||
    input.targets.length > 50
  ) {
    return "Select at least one runner and agent.";
  }
  const runners = new Set<string>();
  for (const target of input.targets) {
    if (
      !target ||
      typeof target.runnerId !== "string" ||
      runners.has(target.runnerId) ||
      !Array.isArray(target.agents) ||
      !target.agents.length ||
      target.agents.length > SKILL_AGENTS.length ||
      new Set(target.agents).size !== target.agents.length ||
      target.agents.some(
        (agent) => !SKILL_AGENTS.some((candidate) => candidate.id === agent),
      )
    ) {
      return "Invalid or duplicate runner/agent selection.";
    }
    runners.add(target.runnerId);
  }
}
