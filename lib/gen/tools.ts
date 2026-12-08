import { tool } from "ai";
import { z } from "zod";
import { runnerManager } from "../runner-manager";
import type { AccessibleContext } from "./decision";

const MAX_LIST_ENTRIES = 200;
const MAX_READ_LINES = 250;
const MAX_READ_CHARS = 24_000;
const MAX_DIFF_CHARS = 24_000;

type ToolResult = Record<string, unknown>;

async function callRunnerReadTool(
  ctx: AccessibleContext,
  runnerId: string,
  method: string,
  payload: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  if (!ctx.runners.some((r) => r.id === runnerId)) {
    return {
      ok: false,
      error: `Runner "${runnerId}" is not connected or not accessible.`,
    };
  }

  try {
    const data = await runnerManager.sendRequest(runnerId, method, payload, timeoutMs);
    return { ok: true, data };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || String(err),
    };
  }
}

function formatNumberedLines(lines: string[], startLine: number): string {
  const formatted = lines.map((line, idx) => `${startLine + idx}: ${line}`).join("\n");
  if (formatted.length <= MAX_READ_CHARS) {
    return formatted;
  }
  return `${formatted.slice(0, MAX_READ_CHARS)}\n... (output truncated at ${MAX_READ_CHARS} characters)`;
}

export function createGenRunnerTools(
  ctx: AccessibleContext,
  onToolCall?: (toolName: string) => void,
) {
  return {
    list_files: tool({
      description:
        "List files and subdirectories in a directory on an accessible Runner. Use this to inspect project structure before planning or delegating tasks.",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        path: z
          .string()
          .describe("Absolute directory path on the Runner (e.g. a Project repoPath or subdirectory)."),
        showHidden: z
          .boolean()
          .optional()
          .describe("Whether to include dotfiles/directories (default false)."),
      }),
      execute: async ({ runnerId, path, showHidden }): Promise<ToolResult> => {
        onToolCall?.("list_files");
        const res = await callRunnerReadTool(ctx, runnerId, "fs.list", {
          path,
          showHidden: Boolean(showHidden),
        });
        if (!res.ok) return { error: res.error };

        const entries: Array<{ name: string; path: string; isDir: boolean }> = Array.isArray(
          res.data?.entries,
        )
          ? res.data.entries
          : [];
        const truncated = entries.length > MAX_LIST_ENTRIES;
        return {
          currentPath: res.data?.currentPath || path,
          parentPath: res.data?.parentPath ?? null,
          totalEntries: entries.length,
          truncated,
          entries: entries.slice(0, MAX_LIST_ENTRIES).map((entry) => ({
            name: entry.name,
            path: entry.path,
            type: entry.isDir ? "dir" : "file",
          })),
        };
      },
    }),

    read_file: tool({
      description:
        "Read UTF-8 text lines from a file on an accessible Runner. Reads up to 250 lines per call with line numbers.",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        path: z.string().describe("Absolute file path on the Runner."),
        startLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("1-based starting line number (default 1)."),
        endLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("1-based inclusive ending line number (default startLine + 199, max 250 lines)."),
      }),
      execute: async ({ runnerId, path, startLine, endLine }): Promise<ToolResult> => {
        onToolCall?.("read_file");
        const start = Math.max(1, startLine ?? 1);
        const end = Math.min(start + MAX_READ_LINES - 1, Math.max(start, endLine ?? start + 199));

        const res = await callRunnerReadTool(ctx, runnerId, "fs.read", {
          path,
          startLine: start,
          endLine: end,
        });
        if (!res.ok) return { error: res.error };

        const rawContent = typeof res.data?.content === "string" ? res.data.content : "";
        // New Runners return totalLines; older Runners ignore startLine/endLine and return raw chunk bytes.
        if (typeof res.data?.totalLines === "number") {
          const lines = rawContent === "" ? [] : rawContent.split("\n");
          const actualStart = typeof res.data.startLine === "number" ? res.data.startLine : start;
          return {
            path: res.data.path || path,
            startLine: actualStart,
            endLine: res.data.endLine ?? actualStart + Math.max(0, lines.length - 1),
            totalLines: res.data.totalLines,
            hasMore: Boolean(res.data.hasMore),
            content: formatNumberedLines(lines, actualStart),
          };
        }

        if (rawContent.includes("\0")) {
          return { error: "Cannot read binary file as text." };
        }
        const allLines = rawContent.split(/\r?\n/);
        const sliced = allLines.slice(start - 1, end);
        const actualEnd = sliced.length > 0 ? start + sliced.length - 1 : 0;
        const hasMore = Boolean(res.data?.hasMore) || end < allLines.length;
        return {
          path: res.data?.path || path,
          startLine: start,
          endLine: actualEnd,
          totalLines: res.data?.hasMore ? undefined : allLines.length,
          hasMore,
          content: formatNumberedLines(sliced, start),
        };
      },
    }),

    search_code: tool({
      description:
        "Search for a text string across files in a directory on an accessible Runner (skips .git, node_modules, build artifacts, and binary files).",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        path: z.string().describe("Absolute directory or file path on the Runner to search."),
        query: z.string().min(1).describe("Text substring to search for."),
        filePattern: z
          .string()
          .optional()
          .describe("Optional filename glob (e.g. '*.ts') or relative path substring (e.g. 'lib/gen')."),
        caseSensitive: z.boolean().optional().describe("Case-sensitive matching (default false)."),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum matches to return (default 40)."),
      }),
      execute: async ({
        runnerId,
        path,
        query,
        filePattern,
        caseSensitive,
        maxResults,
      }): Promise<ToolResult> => {
        onToolCall?.("search_code");
        const res = await callRunnerReadTool(
          ctx,
          runnerId,
          "fs.search",
          {
            path,
            query,
            ...(filePattern ? { filePattern } : {}),
            caseSensitive: Boolean(caseSensitive),
            maxResults: maxResults ?? 40,
          },
          15_000,
        );
        if (!res.ok) {
          if (res.error.toLowerCase().includes("unknown method")) {
            return {
              error:
                "Code search (fs.search) is not supported by this Runner version. Use list_files and read_file instead.",
            };
          }
          return { error: res.error };
        }
        return {
          rootPath: res.data?.rootPath || path,
          matches: Array.isArray(res.data?.matches) ? res.data.matches : [],
          truncated: Boolean(res.data?.truncated),
        };
      },
    }),

    git_status: tool({
      description:
        "Check Git status (current branch, uncommitted changes, modified/untracked files) for a repository on an accessible Runner.",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        repoPath: z.string().describe("Absolute repository path on the Runner."),
      }),
      execute: async ({ runnerId, repoPath }): Promise<ToolResult> => {
        onToolCall?.("git_status");
        const res = await callRunnerReadTool(ctx, runnerId, "git.status", {
          workDir: repoPath,
        });
        if (!res.ok) return { error: res.error };
        return {
          isGitRepo: Boolean(res.data?.isGitRepo),
          hasChanges: Boolean(res.data?.hasChanges),
          ...(res.data?.branch ? { branch: res.data.branch } : {}),
          ...(res.data?.statusText !== undefined ? { statusText: res.data.statusText } : {}),
          ...(res.data?.error ? { error: res.data.error } : {}),
        };
      },
    }),

    git_diff: tool({
      description:
        "Inspect the Git diff of uncommitted changes (or a specific commit) in a repository on an accessible Runner.",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        repoPath: z.string().describe("Absolute repository path on the Runner."),
        commitHash: z
          .string()
          .optional()
          .describe("Optional commit hash to inspect instead of the working tree diff."),
      }),
      execute: async ({ runnerId, repoPath, commitHash }): Promise<ToolResult> => {
        onToolCall?.("git_diff");
        const res = await callRunnerReadTool(
          ctx,
          runnerId,
          "git.diff",
          {
            workDir: repoPath,
            ...(commitHash ? { commitHash } : {}),
          },
          15_000,
        );
        if (!res.ok) return { error: res.error };
        const rawDiff = typeof res.data?.diff === "string" ? res.data.diff : "";
        const truncated = rawDiff.length > MAX_DIFF_CHARS;
        return {
          hasChanges: Boolean(res.data?.hasChanges),
          truncated,
          diff: truncated
            ? `${rawDiff.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated at ${MAX_DIFF_CHARS} characters)`
            : rawDiff,
        };
      },
    }),

    git_log: tool({
      description: "Inspect recent Git commits in a repository on an accessible Runner.",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        repoPath: z.string().describe("Absolute repository path on the Runner."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe("Maximum number of recent commits to return (default 10)."),
      }),
      execute: async ({ runnerId, repoPath, limit }): Promise<ToolResult> => {
        onToolCall?.("git_log");
        const res = await callRunnerReadTool(ctx, runnerId, "git.log", {
          workDir: repoPath,
          limit: limit ?? 10,
        });
        if (!res.ok) return { error: res.error };
        return {
          commits: Array.isArray(res.data?.commits) ? res.data.commits : [],
          ...(res.data?.error ? { error: res.data.error } : {}),
        };
      },
    }),

    git_tag: tool({
      description:
        "List Git tags in a repository on an accessible Runner (newest releases first). Use this for tag/release questions instead of guessing from git_log.",
      inputSchema: z.object({
        runnerId: z.string().describe("ID of the connected Runner."),
        repoPath: z.string().describe("Absolute repository path on the Runner."),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe("Maximum number of tags to return (default 100)."),
      }),
      execute: async ({ runnerId, repoPath, maxResults }): Promise<ToolResult> => {
        onToolCall?.("git_tag");
        const res = await callRunnerReadTool(
          ctx,
          runnerId,
          "git.tag",
          {
            workDir: repoPath,
            limit: maxResults ?? 100,
          },
          15_000,
        );
        if (!res.ok) {
          if (res.error.toLowerCase().includes("unknown method")) {
            return {
              error:
                "Git tag listing (git.tag) is not supported by this Runner version. Delegate the task to a Sub Agent instead of guessing.",
            };
          }
          return { error: res.error };
        }

        const tags = Array.isArray(res.data?.tags) ? res.data.tags.map(String) : [];
        return {
          isGitRepo: Boolean(res.data?.isGitRepo),
          totalTags: typeof res.data?.total === "number" ? res.data.total : tags.length,
          truncated: Boolean(res.data?.truncated),
          ...(res.data?.error ? { error: res.data.error } : {}),
          tags,
        };
      },
    }),
  };
}
