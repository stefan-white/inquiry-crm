import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { refreshDirectoryWork } from "../../../src/lib/customer-mail/directory-changes.ts";
import { digest } from "../../../src/lib/customer-mail/classify.ts";

test("registry edits invalidate old, new and evidence-linked groups and preserve unrelated work", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT);CREATE TABLE evidence(bucket TEXT,data TEXT);CREATE TABLE work(bucket TEXT PRIMARY KEY,status TEXT,due INTEGER,error TEXT)",
    );
    const names = [
      "old.example",
      "new.example",
      "evidence.example",
      "unrelated.example",
    ];
    for (const name of names)
      db.prepare("INSERT INTO work VALUES(?,'completed',0,'')").run(name);
    db.prepare("INSERT INTO evidence VALUES(?,?)").run(
      names[2],
      JSON.stringify({ signal: { fileIds: ["7"] } }),
    );
    const files = new Map([["7", { id: "7", owner: "past-owner" }]]);
    const dir = {
      targets: new Map([["old@old.example", new Set(["7"])]]),
      filesById: files,
      known: new Map(),
      reviewedLinks: new Map(),
      disputed: new Set(),
    };
    const legacy = digest(
      JSON.stringify([
        "customer-mail-v1",
        [["old@old.example", ["7"]]],
        [...files],
        [],
        [],
        [],
      ]),
    );
    db.prepare("INSERT INTO meta VALUES('directory',?)").run(legacy);
    const pending = () =>
      db
        .prepare(
          "SELECT bucket FROM work WHERE status='pending' ORDER BY bucket",
        )
        .all()
        .map((r) => r.bucket);
    const update = () => refreshDirectoryWork(db, dir, new Map());
    db.prepare("INSERT INTO evidence VALUES(?,?)").run(
      "unrelated.example",
      JSON.stringify({
        signal: { facts: { company: "Legacy signing company" } },
      }),
    );
    update();
    assert.deepEqual(pending(), ["unrelated.example"]);
    db.exec("UPDATE work SET status='completed'");
    dir.filesById.get("7").owner = "new-owner";
    dir.targets = new Map([["new@new.example", new Set(["7"])]]);
    update();
    assert.deepEqual(pending(), [
      "evidence.example",
      "new.example",
      "old.example",
    ]);
    db.exec("UPDATE work SET status='completed'");
    update();
    assert.deepEqual(pending(), []);
    dir.filesById.clear();
    dir.targets.clear();
    update();
    assert.deepEqual(pending(), ["evidence.example", "new.example"]);
    db.exec("UPDATE work SET status='completed'");
    dir.disputed.add("buyer@new.example");
    update();
    assert.deepEqual(pending(), [...names].sort());
  } finally {
    db.close();
  }
});
