import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { refreshProjectionClock } from "../../../src/lib/customer-mail/projection-clock.ts";

const day = 86_400_000;
const now = Date.UTC(2027, 0, 5, 12);
const iso = (t) => new Date(t).toISOString();

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT);
    CREATE TABLE evidence(bucket TEXT,at TEXT);
    CREATE INDEX projection_clock_dates ON evidence(at,bucket);
    CREATE TABLE dossiers(bucket TEXT,state TEXT,updated TEXT);
    CREATE TABLE work(bucket TEXT PRIMARY KEY,status TEXT,due INTEGER,error TEXT);
  `);
  function bucket(
    name,
    projected,
    state = "rules_ready",
    status = "completed",
  ) {
    db.prepare("INSERT INTO work VALUES(?,?,?,?)").run(
      name,
      status,
      status === "failed" ? now + day : 0,
      status === "failed" ? "retry" : "",
    );
    db.prepare("INSERT INTO dossiers VALUES(?,?,?)").run(
      name,
      state,
      iso(projected),
    );
  }
  const evidence = (name, at) =>
    db.prepare("INSERT INTO evidence VALUES(?,?)").run(name, iso(at));
  const pending = () =>
    db
      .prepare("SELECT bucket FROM work WHERE status='pending' ORDER BY bucket")
      .all()
      .map((row) => row.bucket);
  return { db, bucket, evidence, pending };
}

test("upgrade schedules all crossed priority and inactivity cutoffs, preserves failed backoff and current dossiers", () => {
  const { db, bucket, evidence, pending } = fixture();
  try {
    const offsets = [
      -day,
      15 * day,
      31 * day,
      90 * day + 1,
      91 * day,
      181 * day,
      366 * day,
      731 * day,
    ];
    for (const [i, offset] of offsets.entries()) {
      bucket("cutoff-" + i, now - 1000);
      evidence("cutoff-" + i, now - offset);
    }
    bucket("already-recomputed", now);
    evidence("already-recomputed", now - 31 * day);
    bucket("future", now - 1000);
    evidence("future", now - 31 * day + 1);
    bucket("no-intake", now - 1000, "context_only");
    evidence("no-intake", now - 31 * day);
    bucket("failed", now - 1000, "rules_ready", "failed");
    evidence("failed", now - 31 * day);
    assert.equal(refreshProjectionClock(db, now), offsets.length);
    assert.deepEqual(
      pending(),
      offsets.map((_, i) => "cutoff-" + i),
    );
    const failed = db
      .prepare("SELECT status,due,error FROM work WHERE bucket='failed'")
      .get();
    assert.deepEqual(
      { ...failed },
      { status: "failed", due: now + day, error: "retry" },
    );
    assert.equal(refreshProjectionClock(db, now + 1), 1);
    assert(pending().includes("future"));
    const before = db.prepare("SELECT total_changes() n").get().n;
    assert.equal(refreshProjectionClock(db, now + 30_000), 0);
    assert.equal(db.prepare("SELECT total_changes() n").get().n, before);
  } finally {
    db.close();
  }
});

test("a stopped collector catches historical site validity changes including context-only groups and a corrected clock", () => {
  const { db, bucket, pending } = fixture();
  try {
    db.exec(
      "CREATE TABLE sites(domain TEXT,status TEXT,checked INTEGER,due INTEGER,entity TEXT)",
    );
    const last = now - 35 * day;
    for (const name of ["expired", "newly-valid", "unaffected"])
      bucket(name, last, "context_only");
    const site = (domain, checked, due) =>
      db
        .prepare("INSERT INTO sites VALUES(?,'found',?,?,'{}')")
        .run(domain, checked, due);
    site("expired", last - day, now);
    site("newly-valid", now, now + day);
    site("unaffected", last + 40 * day, last + 50 * day);
    assert.equal(refreshProjectionClock(db, last), 0);
    assert.equal(refreshProjectionClock(db, now), 2);
    assert.deepEqual(pending(), ["expired", "newly-valid"]);
    db.prepare("UPDATE dossiers SET updated=?").run(iso(now));
    db.exec("UPDATE work SET status='completed'");
    assert.equal(refreshProjectionClock(db, now - 1), 2);
    assert.deepEqual(pending(), ["expired", "newly-valid"]);
  } finally {
    db.close();
  }
});
