const { test } = require("node:test");
const assert = require("node:assert/strict");

test("production V29 LONG requires daily LONG, K below 20, rising K and pivot OR MACD evidence", async () => {
  const { v29EntryChecks } = await import("../scripts/minimal-ema-stoch-replay.mjs");
  assert.deepEqual(v29EntryChecks({ direction:"LONG", currentK:11.7, previousK:9.2, pivotRejection:true, macdExhaustion:false }),
    { extreme:true, slopeAligned:true, structuralReady:true, ready:true });
  assert.equal(v29EntryChecks({ direction:"LONG", currentK:11.7, previousK:9.2, pivotRejection:false, macdExhaustion:false }).ready,false);
  assert.equal(v29EntryChecks({ direction:"LONG", currentK:11.7, previousK:12.2, pivotRejection:true, macdExhaustion:false }).ready,false);
  assert.equal(v29EntryChecks({ direction:"LONG", currentK:21, previousK:19, pivotRejection:true, macdExhaustion:false }).ready,false);
});

test("production V29 SHORT requires daily SHORT, K above 80, falling K and pivot OR MACD evidence", async () => {
  const { v29EntryChecks } = await import("../scripts/minimal-ema-stoch-replay.mjs");
  assert.deepEqual(v29EntryChecks({ direction:"SHORT", currentK:88, previousK:91, pivotRejection:false, macdExhaustion:true }),
    { extreme:true, slopeAligned:true, structuralReady:true, ready:true });
  assert.equal(v29EntryChecks({ direction:"SHORT", currentK:88, previousK:91, pivotRejection:false, macdExhaustion:false }).ready,false);
  assert.equal(v29EntryChecks({ direction:"SHORT", currentK:88, previousK:86, pivotRejection:true, macdExhaustion:false }).ready,false);
  assert.equal(v29EntryChecks({ direction:"SHORT", currentK:79, previousK:82, pivotRejection:true, macdExhaustion:false }).ready,false);
});

test("production V29 replay uses the fixed 2x ATR stop and 5x ATR single target", async () => {
  const { v29RiskLevels } = await import("../scripts/minimal-ema-stoch-replay.mjs");
  assert.deepEqual(v29RiskLevels("LONG",100,2),{stop:96,target:110});
  assert.deepEqual(v29RiskLevels("SHORT",100,2),{stop:104,target:90});
});
