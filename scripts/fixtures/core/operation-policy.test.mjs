import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { acquireProcessLock, assertNoOtherCollector, consumeApproval, fingerprint, maintenanceGate, treeManifest, validateApproval } from "../../operation-policy.mjs";

const temporary = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "crm-operation-test-")));
const now = Date.parse("2026-12-05T00:00:00Z");
const approved = scope => ({
  version: 1, id: "a".repeat(32), scopeDigest: fingerprint(scope), authorizationReference: "synthetic-review",
  approvedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60000).toISOString(),
});

test("collector startup excludes legacy workers while allowing its own launcher ancestry", () => {
  const own = "50 40 /toolchain/node /node_modules/tsx/dist/cli.mjs scripts/collection-worker.ts\n" +
    "60 50 /toolchain/node --import tsx scripts/collection-worker.ts\n40 1 /bin/sh launcher";
  assert.doesNotThrow(() => assertNoOtherCollector(own, 60));
  assert.throws(() => assertNoOtherCollector(own + "\n80 1 /toolchain/node --import tsx /another/collection-worker.ts", 60));
  assert.throws(() => assertNoOtherCollector(own + "\n80 1 /usr/local/bin/tsx /another/collection-worker.ts", 60));
});
test("maintenance approval rejects changed target, payload, expiry and replay across processes", () => {
  const root = temporary();
  const scope = { operation: "restore-database", databaseDigest: "a", sourceDigest: "b", inputs: ["c"] };
  const approval = approved(scope);
  try {
    assert.equal(validateApproval(approval, scope, now), approval.id);
    for (const changed of [{ ...scope, databaseDigest: "other" }, { ...scope, inputs: ["changed"] },
      { ...scope, operation: "projection-rebuild" }, { ...scope, sourceDigest: "changed" }])
      assert.throws(() => validateApproval(approval, changed, now));
    assert.throws(() => validateApproval(approval, scope, now + 60000));
    consumeApproval(approval, scope, root, now);
    assert.throws(() => consumeApproval(approval, scope, root, now));
    const result = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import {consumeApproval} from ${JSON.stringify(new URL("../../operation-policy.mjs", import.meta.url).href)};
       consumeApproval(JSON.parse(process.argv[1]),JSON.parse(process.argv[2]),process.argv[3],Number(process.argv[4]));`,
      JSON.stringify(approval), JSON.stringify(scope), root, String(now)], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("collector mutex excludes other processes and releases automatically after a crash", async () => {
  const root = temporary();
  const file = path.join(root, "collector.sqlite");
  const script = `import {acquireProcessLock} from ${JSON.stringify(new URL("../../operation-policy.mjs", import.meta.url).href)};
    const release = acquireProcessLock(process.argv[1]); console.log("held"); setInterval(()=>{void release;},1000);`;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", script, file], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    await once(holder.stdout, "data");
    assert.throws(() => acquireProcessLock(file), /Another process/);
    const ended = once(holder, "exit");
    holder.kill("SIGKILL");
    await ended;
    const release = acquireProcessLock(file);
    release();
    release();
  } finally { holder.kill(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("manifests bind non-Git source edits and reject symlink redirects", () => {
  const root = temporary();
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/index.ts"), "export const value=1");
    const before = treeManifest(root).digest;
    fs.writeFileSync(path.join(root, "src/index.ts"), "export const value=2");
    assert.notEqual(treeManifest(root).digest, before);
    fs.symlinkSync(path.join(root, "src/index.ts"), path.join(root, "src/link.ts"));
    assert.throws(() => treeManifest(root), /symbolic/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("unapproved maintenance refuses before connecting or mutating a database", async () => {
  const previous = { mode: process.env.CRM_OPERATION_MODE, approval: process.env.CRM_OPERATION_APPROVAL };
  delete process.env.CRM_OPERATION_MODE;
  delete process.env.CRM_OPERATION_APPROVAL;
  try {
    for (const operation of ["restore-database", "seed-admin", "reviewed-profiles", "reviewed-sales",
      "import-whatsapp", "website-backfill", "historical-sync", "projection-rebuild", "projection-increment"])
      await assert.rejects(maintenanceGate(operation), /receipt is required/);
    await assert.rejects(maintenanceGate("arbitrary-shell"), /Unsupported/);
  } finally {
    for (const [key, value] of [["CRM_OPERATION_MODE", previous.mode], ["CRM_OPERATION_APPROVAL", previous.approval]])
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
