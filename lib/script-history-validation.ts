import type { Project } from "@/types/home";
import { runnerManager } from "./runner-manager";

/**
 * Filter a project's script history down to commands that can still run on its
 * runner. Entries are examined in descending usage order; invalid ones are
 * dropped until `limit` valid commands are collected or the history is
 * exhausted.
 *
 * Validation is intentionally conservative:
 * - path-like first tokens must exist and be executable
 * - plain command names must resolve in the runner's shell
 * - compound or otherwise ambiguous commands are kept
 *
 * If the runner is offline or does not support `exec.validate`, the top
 * `limit` entries are returned unvalidated so the UI keeps working.
 */
const BATCH_SIZE = 50;
const TOTAL_TIMEOUT_MS = 10_000;

export type ParsedScriptCommand =
  | { kind: "path"; value: string }
  | { kind: "command"; value: string }
  | { kind: "unknown" };

const SHELL_METACHARACTERS = /[\n\r|;&<>`$(){}[\]*?!"'\\#]/;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const COMMAND_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/;

export function parseScriptCommand(command: string): ParsedScriptCommand {
  const trimmed = command.trim();
  if (!trimmed || SHELL_METACHARACTERS.test(trimmed)) {
    return { kind: "unknown" };
  }

  const tokens = trimmed.split(/\s+/);
  let index = 0;
  while (index < tokens.length && ENV_ASSIGNMENT.test(tokens[index])) {
    index += 1;
  }
  if (index >= tokens.length) return { kind: "unknown" };

  const token = tokens[index];
  if (!token || token.startsWith("-")) return { kind: "unknown" };

  if (token === "." || token === ".." || token.includes("/")) {
    // `~user/...` is not expanded by the runner-side validation script.
    if (token.startsWith("~") && !token.startsWith("~/")) {
      return { kind: "unknown" };
    }
    return { kind: "path", value: token };
  }

  if (COMMAND_NAME.test(token)) {
    return { kind: "command", value: token };
  }

  return { kind: "unknown" };
}

export async function getRunnableScriptHistory(
  project: Pick<Project, "runnerId" | "repoPath">,
  history: Record<string, number>,
  limit = 8,
): Promise<Record<string, number>> {
  const entries = Object.entries(history)
    .filter(([command, count]) => command.trim().length > 0 && Number.isFinite(count))
    .sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return {};

  const fallback = () => Object.fromEntries(entries.slice(0, limit));

  let connectedRunnerId: string | undefined;
  try {
    connectedRunnerId = runnerManager.resolveRunnerId(project.runnerId);
  } catch {
    return fallback();
  }
  if (!connectedRunnerId) return fallback();

  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  try {
    const [projectDirExists] = await runnerManager.validateScriptItems(
      project.runnerId,
      "",
      [{ kind: "dir", value: project.repoPath }],
    );
    if (!projectDirExists) return {};

    const selected: Array<[string, number]> = [];
    for (let start = 0; start < entries.length && selected.length < limit; start += BATCH_SIZE) {
      if (Date.now() > deadline) return fallback();

      const batch = entries.slice(start, start + BATCH_SIZE);
      const parsed = batch.map(([command]) => parseScriptCommand(command));
      const items: Array<{ kind: "path" | "command"; value: string }> = [];
      const itemIndexes: number[] = [];
      parsed.forEach((entry, index) => {
        if (entry.kind === "unknown") return;
        items.push({ kind: entry.kind, value: entry.value });
        itemIndexes.push(index);
      });

      const results = items.length > 0
        ? await runnerManager.validateScriptItems(project.runnerId, project.repoPath, items)
        : [];

      const resultByIndex = new Map<number, boolean>();
      itemIndexes.forEach((index, resultIndex) => {
        resultByIndex.set(index, results[resultIndex] === true);
      });

      for (let index = 0; index < batch.length && selected.length < limit; index += 1) {
        const entry = parsed[index];
        const valid = entry.kind === "unknown" ? true : resultByIndex.get(index) === true;
        if (valid) selected.push(batch[index]);
      }
    }

    return Object.fromEntries(selected);
  } catch (error) {
    console.warn(
      `[script-history] validation unavailable for project ${project.repoPath}:`,
      error instanceof Error ? error.message : String(error),
    );
    return fallback();
  }
}
