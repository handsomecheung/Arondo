import test from "node:test";
import assert from "node:assert/strict";
import {
  clearCostQuotaScopeCache,
  DEFAULT_COST_MODEL_LINES,
  getCostQuotaScope,
  getCostQuotaScopeStatus,
  isCostQuotaScopeExhausted,
  markCostQuotaScopeExhausted,
  parseCostModelLines,
  validateCostModelLines,
} from "./costModels";

test("parseCostModelLines sorts by cost ascending and preserves free models first", () => {
  const entries = parseCostModelLines([
    "# comment",
    "claude | haiku | 0.10 # cheap",
    "opencode | opencode/deepseek-v4.1-flash-free | 0 # free",
    "codex | gpt-6-luna | 0.15",
  ]);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].agentType, "opencode");
  assert.equal(entries[0].cost, 0);
  assert.equal(entries[1].agentType, "claude");
  assert.equal(entries[2].agentType, "codex");
});

test("parseCostModelLines returns empty array when explicitly empty", () => {
  assert.deepEqual(parseCostModelLines([]), []);
  assert.ok(parseCostModelLines(DEFAULT_COST_MODEL_LINES).length > 0);
});

test("validateCostModelLines rejects malformed entries", () => {
  assert.equal(validateCostModelLines(DEFAULT_COST_MODEL_LINES), null);
  assert.match(validateCostModelLines(["bad-line"]) ?? "", /Line 1/);
  assert.match(validateCostModelLines(["unknown | m | 0"]) ?? "", /Unknown agentType/);
  assert.match(validateCostModelLines(["claude | haiku | -1"]) ?? "", /non-negative/);
});

test("getCostQuotaScope groups shared quota pools", () => {
  assert.equal(getCostQuotaScope("opencode", "opencode/big-pickle"), "opencode:free");
  assert.equal(getCostQuotaScope("opencode", "opencode-go/qwen3.8-flash"), "opencode:go");
  assert.equal(getCostQuotaScope("antigravity", "Gemini 4 Hydrogen (Low)"), "antigravity:gemini");
  assert.equal(getCostQuotaScope("antigravity", "Claude Sonnet 5.5 (Medium)"), "antigravity:other");
  assert.equal(getCostQuotaScope("claude", "haiku"), "claude");
});

test("cost quota scope cache expires after TTL", async () => {
  clearCostQuotaScopeCache();
  assert.equal(isCostQuotaScopeExhausted("r1", "opencode:free"), false);
  markCostQuotaScopeExhausted("r1", "opencode:free", 50);
  assert.equal(isCostQuotaScopeExhausted("r1", "opencode:free"), true);
  assert.equal(isCostQuotaScopeExhausted("r2", "opencode:free"), false);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(isCostQuotaScopeExhausted("r1", "opencode:free"), false);
});

test("cost quota scope status reports exhaustion reset time", () => {
  clearCostQuotaScopeCache();
  const now = Date.now();
  markCostQuotaScopeExhausted("r1", "opencode:free", 5000);
  const exhausted = getCostQuotaScopeStatus("r1", "opencode:free", now);
  assert.equal(exhausted.exhausted, true);
  assert.ok((exhausted.resetsAt ?? 0) > now);
  assert.deepEqual(getCostQuotaScopeStatus("r2", "opencode:free", now), { exhausted: false });
  assert.deepEqual(getCostQuotaScopeStatus("r1", "opencode:free", now + 6000), { exhausted: false });
});
