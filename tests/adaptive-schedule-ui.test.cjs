const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("adaptive schedule is independent, authenticated, and paper-scan-only", () => {
  const workflow = fs.readFileSync(".github/workflows/adaptive-intelligence.yml", "utf8");
  assert.ok(workflow.includes('cron: "47 */4 * * *"'));
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /secrets\.CRON_SECRET/);
  assert.match(workflow, /api\/adaptive\/scan/);
  assert.doesNotMatch(workflow, /api\/cron(?!\/adaptive)/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.ok(workflow.includes("if: github.ref == 'refs/heads/main'"));
});

test("adaptive dashboard reads only its own status endpoint and preserves research-only messaging", () => {
  const page = fs.readFileSync("app/adaptive/page.tsx", "utf8");
  const route = fs.readFileSync("app/api/adaptive/status/route.ts", "utf8");
  const main = fs.readFileSync("app/page.tsx", "utf8");
  assert.match(page, /api\/adaptive\/status/);
  assert.match(page, /PAPER RESEARCH ONLY/);
  assert.match(page, /STRATEGY_REGISTRY/);
  assert.match(route, /getLatestScanPointer/);
  assert.match(route, /getScan/);
  assert.doesNotMatch(route, /lib\/strategy|api\/cron|sendAlert|placeFutures|sendorder/i);
  assert.match(main, /RESET TRADE/);
  assert.match(main, /Trade history/);
  assert.ok(main.includes('href="/adaptive"'));
});
