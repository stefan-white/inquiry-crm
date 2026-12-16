import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import test from "node:test";

async function verifyBackupTree(width) {
  const cwd = await mkdtemp(join(tmpdir(), "crm-private-backup-test-"));
  const scope = createHash("sha256").update("3306/crm_backup_fixture").digest("hex").slice(0, 20);
  const root = join(cwd, ".local", "mail-auto-review", scope);
  const keep = ["operations/history-crosscheck-test.json", "operations/reviewed-sales.json",
    "operations/proposals/test.json", "daily-briefings/test/day/editorial.json", "inquiry-ai/day.json", "followup-reviews/test.json",
    "reviewed-organization-sources.json", "company-directory/review-2.json", "company-directory/followup-2.json",
    "company-directory/attachments-2/" + "a".repeat(64)];
  for (let i = 0; i < width; i++) {
    const account = String(i + 10);
    const attachment = createHash("sha256").update(account).digest("hex");
    keep.push("operations/reviewed-" + account + ".json", "company-directory/followup-" + account + ".json",
      "daily-briefings/" + account + "/2024-02-29/editorial.json", "company-directory/attachments-" + account + "/" + attachment);
  }
  const excluded = ["cache/test.json", "company-directory/unrelated.json", ".env",
    "operations/ignored.json", "daily-briefings/.draft.json", "company-directory/attachments-2/unpublished"];
  const source = name => join(name.startsWith("company-directory/") ? join(cwd, ".local") : root, name);
  try {
    for (const name of [...keep, ...excluded].reverse()) {
      await mkdir(dirname(source(name)), { recursive: true });
      await writeFile(source(name), JSON.stringify({ fixture: name, payload: "资料".repeat(width + name.length) }));
    }
    const sqlite = join(root, "operations/dossiers.sqlite");
    await writeFile(sqlite, "", { mode: 0o600 });
    const db = new DatabaseSync(sqlite);
    db.exec("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT)");
    db.prepare("INSERT INTO meta VALUES (?,?)").run("intakeBaseline", JSON.stringify({ inbox: 12, archive: 35 }));
    db.close();
    const script = fileURLToPath(new URL("../../backup-private.mjs", import.meta.url));
    const run = (...args) => JSON.parse(execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], {
      cwd, encoding: "utf8", env: { PATH: process.env.PATH, DATABASE_URL: "mysql://backup_fixture@127.0.0.1/crm_backup_fixture" },
    }));
    const result = run();
    assert.equal(result.restoredAndVerified, keep.length);
    assert.equal((await stat(result.archive)).mode & 0o777, 0o600);
    const dir = join(cwd, "restore");
    await mkdir(dir);
    execFileSync("tar", ["-xzf", result.archive, "-C", dir]);
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.intakeBaseline, { inbox: 12, archive: 35 });
    assert.deepEqual(manifest.files.map(f => f.path), [...keep].sort());
    for (const file of manifest.files) {
      const bytes = await readFile(join(dir, file.path));
      assert.equal(bytes.length, file.bytes);
      assert.deepEqual(bytes, await readFile(source(file.path)));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
    }
    for (const name of [...excluded, "operations/dossiers.sqlite"]) {
      await assert.rejects(stat(join(dir, name)), { code: "ENOENT" });
    }
    const live = new DatabaseSync(sqlite);
    try {
      live.exec("PRAGMA journal_mode=WAL");
      const fixtureRows = Array.from({ length: width + 1 }, (_, i) => ["fixture-" + i, "committed in WAL " + i]);
      for (const [key, value] of fixtureRows) live.prepare("INSERT INTO meta VALUES (?,?)").run(key, value);
      const full = run("--with-projection");
      assert.equal(full.restoredAndVerified, keep.length + 1);
      const snapshot = join(cwd, "full");
      await mkdir(snapshot);
      execFileSync("tar", ["-xzf", full.archive, "-C", snapshot]);
      const restored = new DatabaseSync(join(snapshot, "operations/dossiers.sqlite"), {readOnly:true});
      try {
        const rows = restored.prepare("SELECT k,v FROM meta WHERE k LIKE 'fixture-%' ORDER BY k").all();
        assert.deepEqual(rows.map(({ k, v }) => [k, v]), fixtureRows);
      }
      finally { restored.close(); }
      await assert.rejects(stat(join(snapshot, "operations/dossiers.sqlite-wal")), {code:"ENOENT"});
    } finally { live.close(); }
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

test("allowlisted private file trees round-trip byte for byte with and without live WAL snapshots", async () => {
  for (const width of [0, 1, 3]) await verifyBackupTree(width);
});
