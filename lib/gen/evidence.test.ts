import test from "node:test";
import assert from "node:assert/strict";
import {
  addUnverifiedCaveat,
  buildEvidenceRetryInstruction,
  claimsVerification,
  extractEvidenceToolName,
  validateDecisionEvidence,
} from "./evidence";
import { isAbsenceRepoFact, mergeMemoryFacts } from "./memory-facts";

test("validateDecisionEvidence rejects verification claims with no tool call", () => {
  const res = validateDecisionEvidence(
    {
      action: "direct_reply",
      messageToUser: "I checked git tag and there are no tags.",
    },
    new Set(),
  );

  assert.equal(res.ok, false);
  assert.match(String(res.reason), /no read-only tool was called/i);
});

test("validateDecisionEvidence rejects evidence that cites an uncalled tool", () => {
  const res = validateDecisionEvidence(
    {
      action: "direct_reply",
      messageToUser: "There are 19 tags.",
      evidence: ["git_tag(args) => 19 tags"],
    },
    new Set(["git_log"]),
  );

  assert.equal(res.ok, false);
  assert.match(String(res.reason), /"git_tag".*not called/i);
});

test("validateDecisionEvidence accepts evidence backed by a real tool call", () => {
  const res = validateDecisionEvidence(
    {
      action: "direct_reply",
      messageToUser: "There are 19 tags.",
      evidence: ["git_tag(args) => 19 tags"],
    },
    new Set(["git_tag"]),
  );

  assert.deepEqual(res, { ok: true });
});

test("validateDecisionEvidence ignores non-direct replies and requires tool names in evidence", () => {
  assert.deepEqual(
    validateDecisionEvidence(
      { action: "delegate_agent", messageToUser: "Delegating to a Sub Agent." },
      new Set(),
    ),
    { ok: true },
  );

  const badEntry = validateDecisionEvidence(
    { action: "direct_reply", messageToUser: "No tags.", evidence: ["there are no tags"] },
    new Set(["git_tag"]),
  );
  assert.equal(badEntry.ok, false);
  assert.match(String(badEntry.reason), /must start with a tool name/i);
});

test("verification claim detection covers the reported failure phrasing", () => {
  assert.equal(claimsVerification("经过核实，nami 仓库本地确实没有任何 Git Tag"), true);
  assert.equal(claimsVerification("git tag 的完整输出确实为空"), true);
  assert.equal(claimsVerification("The git tag output is empty."), true);
  assert.equal(claimsVerification("nami 项目路径是 /repos/nami"), false);
  assert.equal(claimsVerification("Hi! I'm Gen, your orchestrator."), false);
});

test("extractEvidenceToolName parses the documented evidence format", () => {
  assert.equal(extractEvidenceToolName('git_tag({"repoPath":"/x"}) => 19 tags'), "git_tag");
  assert.equal(extractEvidenceToolName("read_file: 10 lines"), "read_file");
  assert.equal(extractEvidenceToolName("there are 19 tags"), null);
});

test("buildEvidenceRetryInstruction names the rejected reason and the tools actually called", () => {
  const text = buildEvidenceRetryInstruction("no tool was called", new Set(["git_log"]));
  assert.match(text, /no tool was called/);
  assert.match(text, /git_log/);
  assert.match(text, /git_tag/);
});

test("addUnverifiedCaveat matches the reply language", () => {
  assert.match(addUnverifiedCaveat("タグはありません"), /検証できていません/);
  assert.match(addUnverifiedCaveat("没有标签"), /未能通过只读工具验证/);
  assert.match(addUnverifiedCaveat("There are no tags."), /could not verify/);
});

test("isAbsenceRepoFact flags the facts that poisoned Gen memory", () => {
  assert.equal(isAbsenceRepoFact("nami project repo git tag is empty"), true);
  assert.equal(isAbsenceRepoFact("nami project repo git tag output is empty"), true);
  assert.equal(isAbsenceRepoFact("Arondo project contains release tags such as v0.3.32"), false);
  assert.equal(isAbsenceRepoFact("nami project path is /repos/nami"), false);
  assert.equal(isAbsenceRepoFact("タグはありません"), true);
  assert.equal(isAbsenceRepoFact("标签为空"), true);
});

test("mergeMemoryFacts drops absence claims, dedupes, and caps the list", () => {
  const existing = ["Arondo path is /repos/Arondo"];
  const merged = mergeMemoryFacts(existing, [
    "nami has no tags",
    "Arondo path is /repos/Arondo",
    "nami branch is dev",
  ]);

  assert.deepEqual(merged, ["Arondo path is /repos/Arondo", "nami branch is dev"]);
  assert.deepEqual(mergeMemoryFacts(existing, ["repo tag output is empty"]), existing);
  assert.equal(mergeMemoryFacts([], Array.from({ length: 40 }, (_, i) => `fact-${i}`)).length, 30);
});
