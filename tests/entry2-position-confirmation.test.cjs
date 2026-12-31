const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const api = fs.readFileSync(path.join(root, "app/api/signals/route.ts"), "utf8");
const page = fs.readFileSync(path.join(root, "app/page.tsx"), "utf8");

test("active-position API exposes only a later same-direction ENTRY_2 observation", () => {
  assert.match(api, /h\.type==="ENTRY_2"&&h\.status==="OBSERVATION"/);
  assert.match(api, /h\.direction===s\.direction/);
  assert.match(api, /Number\(h\.timestamp\)>Number\(s\.timestamp\)/);
  assert.match(api, /entry2Confirmation:entry2Confirmation\?\{timestamp:Number\(entry2Confirmation\.timestamp\)\}:null/);
});

test("Active Position displays ENTRY_2 separately from existing management status", () => {
  assert.match(page, /ENTRY_2 CONFIRMATION · DETECTED/);
  assert.match(page, /isActive&&a\.entry2Confirmation/);
  assert.match(page, /a\.managementAdvice\?\.recommendation/);
});
