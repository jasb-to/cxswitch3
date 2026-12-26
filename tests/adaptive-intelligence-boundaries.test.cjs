const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const registry = fs.readFileSync("lib/adaptive/registry.ts", "utf8");
const types = fs.readFileSync("lib/adaptive/types.ts", "utf8");
const regime = fs.readFileSync("lib/adaptive/regime.ts", "utf8");
const selector = fs.readFileSync("lib/adaptive/selector.ts", "utf8");
const architecture = fs.readFileSync("docs/adaptive-intelligence-architecture.md", "utf8");

test("catalogue contains exactly the ten selected strategies and keeps them research-only", () => {
  const ids = [...registry.matchAll(/id: "([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, 10);
  for (const id of [
    "market-structure",
    "break-of-structure",
    "support-resistance",
    "breakout-patterns",
    "fair-value-gap",
    "supply-demand-order-blocks",
    "momentum-indicators",
    "oscillators",
    "divergence",
    "volume-analysis",
  ]) assert.ok(ids.includes(id), `Missing selected strategy: ${id}`);
  assert.match(registry, /implementationStatus: "RESEARCH_ONLY"/);
  assert.doesNotMatch(registry, /moon-phases|elliott-wave|gann-angles|harmonic-patterns/);
});

test("adaptive foundation has no dependency on V29 or Chronos", () => {
  for (const source of [types, registry, regime, selector]) {
    assert.doesNotMatch(source, /from ["'][^"']*strategy(?:\.ts)?["']/);
    assert.doesNotMatch(source, /chronos|huggingface/i);
  }
  assert.match(architecture, /Chronos-3 is optional context/);
  assert.match(architecture, /V29 remains the authoritative, unchanged benchmark/);
});

test("market regime classifier has explicit unknown and non-repainting input contracts", () => {
  assert.match(types, /confirmedRangeBreak\?: boolean/);
  assert.match(regime, /"UNKNOWN"/);
  assert.match(regime, /"BREAKOUT_ATTEMPT"/);
  assert.match(regime, /"RANGING"/);
});

test("strategy candidates are independently assessed and never winner-takes-all", () => {
  assert.match(selector, /return candidates\.map/);
  assert.doesNotMatch(selector, /\.sort\(/);
  assert.match(selector, /PAPER_ONLY/);
  assert.match(selector, /MIN_VALIDATION_SAMPLES = 30/);
  assert.match(selector, /MIN_REWARD_RISK = 1\.5/);
});

test("strategy performance is regime-aware and uses strategy-wide fallback", () => {
  assert.match(selector, /row\.regime === candidate\.regime/);
  assert.match(selector, /row\.regime === "ALL"/);
  assert.match(selector, /averageR > 0/);
  assert.match(selector, /profitFactor > 1/);
});

test("architecture documents overlap and defers the lower-priority strategy list", () => {
  assert.match(architecture, /ten selected strategy families/);
  assert.match(architecture, /correlated features as independent votes/);
  assert.match(architecture, /moon phases/);
});
