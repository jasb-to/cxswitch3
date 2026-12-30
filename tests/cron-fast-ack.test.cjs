const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const route = fs.readFileSync(
  path.join(process.cwd(), "app/api/cron/route.ts"),
  "utf8"
);

test("cron acknowledges the scheduler before running the long scan", () => {
  assert.match(route, /import\s*\{\s*NextResponse,\s*after\s*\}\s*from\s*["']next\/server["']/);
  const handler = route.slice(route.indexOf("export async function GET"));
  assert.match(handler, /after\(async\s*\(\)\s*=>\s*\{/);
  assert.match(handler, /return NextResponse\.json\(\{success:true,accepted:true,runId:String\(started\)\}\)/);
  assert.ok(
    handler.indexOf("after(async()=>{") < handler.indexOf("return NextResponse.json({success:true,accepted:true"),
    "the response must be returned after registering the background callback"
  );
  const callbackStart = handler.indexOf("after(async()=>{");
  const callbackEnd = handler.indexOf("\\n   });\\n return NextResponse.json({success:true,accepted:true", callbackStart);
  assert.ok(callbackEnd > callbackStart, "background callback boundary must be present");
  assert.doesNotMatch(handler.slice(callbackStart, callbackEnd), /return NextResponse\\.json\\(/);
});

test("cron keeps its distributed lock around the background scan", () => {
  const handler = route.slice(route.indexOf("export async function GET"));
  assert.ok(handler.indexOf("claimCronLock(lockToken)") < handler.indexOf("after(async()=>{"));
  assert.ok(handler.indexOf("releaseCronLock(lockToken)") > handler.indexOf("after(async()=>{"));
  assert.match(handler, /if\(!acquired\)return NextResponse\.json\(\{success:true,skipped:true,reason:"distributed_lock_held"\}\)/);
});

test("Kraken market prefetch uses bounded batches without bypassing shared rate limits", () => {
  assert.match(route, /const PREFETCH_BATCH_SIZE=3/);
  assert.match(route, /await Promise\.all\(batch\.map\(async\(pair\)=>\{/);
  assert.match(route, /getCandles\(krakenPairFormat\(pair\+"\/USD"\),60\)/);
  assert.match(route, /getCandles\(krakenPairFormat\(pair\+"\/USD"\),240\)/);
  assert.match(route, /getCandles\(krakenPairFormat\(pair\+"\/USD"\),15\)/);
  assert.match(route, /getCurrentPrice\(krakenPairFormat\(pair\+"\/USD"\)\)/);
});
