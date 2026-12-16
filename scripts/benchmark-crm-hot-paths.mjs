// node scripts/benchmark-crm-hot-paths.mjs /path/to/baseline /path/to/candidate
// Both source trees need installed dependencies and the generated Prisma client.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function measure(name, operation, repetitions = 1, beforeBatch) {
  const samples = [];
  let result;
  for (let run = 0; run < 6; run++) {
    beforeBatch?.();
    const start = performance.now();
    for (let i = 0; i < repetitions; i++) result = operation();
    if (run > 0) samples.push((performance.now() - start) / repetitions);
  }
  const digest = createHash("sha256").update(JSON.stringify(result)).digest("hex");
  samples.sort((a, b) => a - b);
  return { name, ms: samples[2], p90: samples[4], digest };
}

function runBenchmarks() {
  // The parent starts this process in the isolated fixture tree, with its tsconfig.
  const require = createRequire(join(process.cwd(), "package.json"));
  require("tsx/cjs");
  const load = (name) => require("./src/lib/customer-mail/" + name + ".ts");
  const { operationsStore, setSetting } = load("store");
  const { intakeVersion, groupBucket } = load("classify");
  const { indexedRequests } = load("daily");
  const { matchOperatorForwards } = load("operator-forwards");
  const { drain } = load("project");
  const db = operationsStore();
  try {
    const results = [];
    const putWork = db.prepare("INSERT INTO work(bucket,status,due) VALUES(?,?,?)");
    let filled = 0;
    for (const count of [1000, 9000, 25000]) {
      db.exec("BEGIN");
      for (; filled < count; filled++) {
        putWork.run("bucket-" + String(filled).padStart(6, "0"), filled % 373 ? "completed" : "failed", 2);
      }
      db.exec("COMMIT");
      results.push(measure("drain-idle-" + count, () => drain(db, {}, 1, 1), 60));
    }

    results.push(measure("drain-active-25000", () => drain(db, {}, 1, 1), 25,
      () => db.exec("UPDATE work SET status='pending',due=0")));

    const inquiries = Array.from({length: 450}, (_, i) => ({
      key: "request-" + i, at: "2021-01-01T00:00:00.000Z", kind: i % 5 === 4 ? "邮件询盘" : "网站表单",
      peer: "user" + i + "@example.test", originalSubject: "Request " + i,
      originalMessageId: "message-" + i, need: "Need an equipment quotation of the type " + i,
    }));
    const letters = Array.from({length: 1500}, (_, i) => {
      const inquiry = inquiries[i % inquiries.length];
      return { id: i, subject: "Fwd: " + inquiry.originalSubject, sender: "operator@example.test",
        text: "Synthetic historical correspondence. ".repeat(75) + "email " +
          (i % 3 ? inquiry.peer : "unknown@example.test") + " company\n" + inquiry.need,
        recipients: { to: [{address: "sales@example.test"}] }, occurredAt: new Date("2021-01-02") };
    });
    const active = new Set(["sales@example.test"]);
    results.push(measure("forward-450-inquiries-1500-letters", () => {
      const { matches, uncertain } = matchOperatorForwards(inquiries, letters, active);
      return [[...matches], [...uncertain].sort()];
    }));

    const address = i => "f" + (i % 2700) + "@firm" + (i % 2700) + ".test";
    const message = i => "key" + (i % 100 === 4 ? i - 1 : i);
    const insertSource = db.prepare("INSERT INTO sources VALUES(?,?,?,?,?,?)");
    const insertEvidence = db.prepare("INSERT INTO evidence VALUES(?,?,?,?,?,?,?,?,?)");
    db.exec("BEGIN");
    for (let i = 0; i < 40000; i++) {
      const src = i % 3 === 0 ? "archive" : "inbox", peer = address(i), key = message(i);
      const author = { author: peer, occurrence: i % 7 === 0 ? "表单填报人" : "邮件", text: "Content ".repeat(70) };
      const data = JSON.stringify({ author, ...(i % 83 === 0 && {buyerRequest: "Synthetic request"}),
        signal: { facts: { authoredExcerpt: "Fixture ".repeat(50) } } });
      insertSource.run(src, i, String(i % 7 + 1), "", key, i % 999 === 0 ? "spam" : "eligible");
      insertEvidence.run(src, i, groupBucket(peer), peer, key,
        new Date(Date.UTC(2021, 0, 1) + i * 4000000).toISOString(), i % 5 === 0 ? "out" : "in", "lane", data);
    }
    setSetting(db, "ready", "fixture");
    setSetting(db, "projection", intakeVersion);
    db.exec("COMMIT");
    const scope = { own: [1,2,3,4,5].map(id => ({id: String(id)})), stamp: "fixture" };
    const reviewed = Array.from({length: 120}, (_, i) => message(i * 307 + 17));
    for (const [name, start, end, includedKeys] of [
      ["inquiries-all-reviewed", "2000-01-01", "2026-11-28", reviewed],
      ["inquiries-year-reviewed", "2025-01-01", "2026-01-01", reviewed],
      ["inquiries-year-rules", "2025-01-01", "2026-01-01", []],
    ]) {
      results.push(measure(name, () => indexedRequests(scope, {start: new Date(start), end: new Date(end)},
        new Set([address(77)]), {includedKeys}, new Set([address(293), address(134)]))));
    }
    return results;
  } finally {
    db.close();
  }
}

if (process.argv[2] === "--fixture-worker") {
  const fixture = realpathSync(process.cwd());
  assert.equal(dirname(fixture), realpathSync(tmpdir()));
  assert.match(basename(fixture), /^crm-hot-paths-[a-z0-9]+$/i);
  // Database credentials from the caller never enter the benchmark.
  process.env.DATABASE_URL = "mysql://localhost:1/benchmark_synthetic";
  process.stdout.write(JSON.stringify(runBenchmarks()));
} else {
  const trees = process.argv.length > 2 ? process.argv.slice(2) : [process.cwd()];
  const results = trees.map(tree => {
    const path = resolve(tree);
    const fixture = mkdtempSync(join(tmpdir(), "crm-hot-paths-"));
    try {
      cpSync(join(path, "src"), join(fixture, "src"), { recursive: true, dereference: true });
      copyFileSync(join(path, "tsconfig.json"), join(fixture, "tsconfig.json"));
      symlinkSync(join(path, "node_modules"), join(fixture, "node_modules"), "dir");
      // Export a private function only on the temporary copy of its original source.
      appendFileSync(join(fixture, "src/lib/customer-mail/daily.ts"), "\nexport { indexedRequests };\n");
      const worker = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--fixture-worker"], {
        cwd: fixture, encoding: "utf8", env: {PATH: process.env.PATH, TMPDIR: tmpdir(), NODE_NO_WARNINGS: "1"},
      });
      if (worker.error) throw worker.error;
      if (worker.status !== 0) throw new Error(worker.stderr || "Benchmark worker failed");
      return JSON.parse(worker.stdout);
    } finally {
      rmSync(fixture, {recursive: true, force: true});
    }
  });
  console.log("Source trees in measurement order", ...trees.map(tree => resolve(tree)));
  console.log("Median milliseconds, five samples after one warmup");
  results[0].forEach(({name, digest, ms}, i) => {
    const measurements = results.map((rows, index) => {
      assert.equal(rows[i].name, name);
      assert.equal(rows[i].digest, digest, name + " output differs in " + trees[index]);
      return rows[i].ms.toFixed(3) + " ms (" + (ms / rows[i].ms).toFixed(2) + "x)";
    });
    console.log(name, ...measurements, digest.slice(0, 12));
    if (results.length === 2) {
      const [baseline, candidate] = results.map(rows => ({ p50: rows[i].ms, p90: rows[i].p90 }));
      console.log("CRM_HOTSPOT", JSON.stringify({ name, baseline, candidate }));
    }
  });
}
