export const RUNNER_READ_TOOL_NAMES = [
  "list_files",
  "read_file",
  "search_code",
  "git_status",
  "git_diff",
  "git_log",
  "git_tag",
] as const;

export type RunnerReadToolName = (typeof RUNNER_READ_TOOL_NAMES)[number];

export interface EvidenceCheckedDecision {
  action: "ask_user" | "delegate_agent" | "direct_reply";
  messageToUser: string;
  evidence?: string[];
}

export interface DecisionEvidenceValidation {
  ok: boolean;
  reason?: string;
}

// Phrases that assert a verification/observation actually happened. A reply
// using them without a matching tool call is treated as an unsupported claim.
const VERIFICATION_CLAIM_PATTERNS: RegExp[] = [
  /\b(i|we)\s+(just\s+|already\s+)?(checked|verified|confirmed|inspected|queried|ran|executed|listed)\b/i,
  /\b(checked|verified|confirmed|inspected)\s+(via|using|with|through)\b/i,
  /\b(verified|confirmed)\s+that\b/i,
  /\b(git\s+tag|git\s+log|git\s+status|git\s+diff|git\s+branch)\b[^.\n]*\b(output|result|shows?|returned)\b/i,
  /確認(した|しました|済み)/,
  /検証(した|しました|済み)/,
  /検索(した|しました)結果/,
  /実行(した|しました)結果/,
  /经(过)?(核实|确认|检查|检索|验证)/,
  /(核实|确认|检查|验证)(了|过|结果|显示)/,
  /输出[^。\n]{0,8}空/,
  /結果[^。\n]{0,8}空/,
];

export function claimsVerification(message: string): boolean {
  return VERIFICATION_CLAIM_PATTERNS.some((pattern) => pattern.test(message));
}

// Evidence entries must start with the tool name, e.g.
// `git_tag({"repoPath":"/repo"}) => 19 tags`.
export function extractEvidenceToolName(entry: string): string | null {
  const match = /^\s*`?([a-zA-Z][a-zA-Z0-9_]*)`?\s*[(:]/.exec(entry);
  return match ? match[1] : null;
}

export function validateDecisionEvidence(
  decision: EvidenceCheckedDecision,
  calledTools: ReadonlySet<string>,
): DecisionEvidenceValidation {
  if (decision.action !== "direct_reply") {
    return { ok: true };
  }

  const evidence = decision.evidence ?? [];
  const cited = new Set<string>();

  for (const entry of evidence) {
    const name = extractEvidenceToolName(entry);
    if (!name) {
      return {
        ok: false,
        reason: `evidence entry must start with a tool name, got: ${entry.slice(0, 160)}`,
      };
    }
    if (!(RUNNER_READ_TOOL_NAMES as readonly string[]).includes(name)) {
      return { ok: false, reason: `evidence cites unknown tool "${name}"` };
    }
    if (!calledTools.has(name)) {
      return {
        ok: false,
        reason: `evidence cites "${name}", which was not called in this run (called: ${
          [...calledTools].join(", ") || "none"
        })`,
      };
    }
    cited.add(name);
  }

  if (claimsVerification(decision.messageToUser) && cited.size === 0) {
    return {
      ok: false,
      reason:
        "the reply claims a verification/check but no read-only tool was called in this run and no evidence was provided",
    };
  }

  return { ok: true };
}

export function buildEvidenceRetryInstruction(
  reason: string,
  calledTools: ReadonlySet<string>,
): string {
  return [
    "Your previous submit_decision was rejected by the evidence validator.",
    `Reason: ${reason}`,
    `Tools you actually called in the rejected run: ${[...calledTools].join(", ") || "none"}.`,
    "Do one of the following, then call submit_decision again:",
    "- Call the read-only tool that can answer the question (git_tag for tags; do not infer tags from git_log).",
    "- If no available tool can answer it, set action to `delegate_agent` so a Sub Agent can run the exact command.",
    "- If you must answer without tools, say plainly that you could not verify it and remove any claim that you checked, verified, or executed it.",
    "Never cite a tool that you did not call in this run.",
  ].join("\n");
}

type ReplyLanguage = "ja" | "zh" | "en";

function detectReplyLanguage(message: string): ReplyLanguage {
  if (/[\u3040-\u30ff]/.test(message)) return "ja";
  if (/[\u4e00-\u9fff]/.test(message)) return "zh";
  return "en";
}

const UNVERIFIED_CAVEAT: Record<ReplyLanguage, string> = {
  ja: "⚠️ この回答は読み取り専用ツールでは検証できていません（記憶や以前の会話に基づく推測を含む可能性があります）。正確に確認するには Sub Agent にコマンドを実行させてください。\n\n",
  zh: "⚠️ 该回答未能通过只读工具验证（可能包含基于记忆或此前对话的推测）。如需准确确认，请让 Sub Agent 执行相应命令。\n\n",
  en: "⚠️ I could not verify this with my read-only tools; it may rely on memory or earlier context. Delegate to a Sub Agent if you need an exact check.\n\n",
};

// Last-resort guard: keep the model's text but stop it from presenting an
// unverified claim as a checked fact.
export function addUnverifiedCaveat(message: string): string {
  return UNVERIFIED_CAVEAT[detectReplyLanguage(message)] + message.trim();
}
