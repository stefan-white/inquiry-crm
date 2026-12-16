import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { publicAddress } from "../../../src/lib/imap/target.ts";
import { migrateWebsiteFixture } from "../../website-fixture-schema.mjs";

test("offline IMAP address classification preserves public and reserved address families", () => {
  for (const octet of [1, 2, 17, 127, 254]) {
    const word = octet.toString(16);
    for (const address of [`8.8.8.${octet}`, `1.1.1.${octet}`, `2606:4700:4700::${word}`]) {
      assert.equal(publicAddress(address), true, address);
    }
    for (const address of [`10.0.0.${octet}`, `127.0.0.${octet}`, `172.16.0.${octet}`,
      `192.168.0.${octet}`, `169.254.1.${octet}`, `198.51.100.${octet}`,
      `2001:db8::${word}`, `fd12::${word}`, `fe80::${word}`]) {
      assert.equal(publicAddress(address), false, address);
    }
  }
});

test("website fixtures discover every migration and apply dependent changes in order", async () => {
  for (const count of [1, 3, 7]) {
    const sequence = Array.from({ length: count }, (_, i) => i + 1);
    for (const insertion of [sequence, [...sequence].reverse()]) {
      const root = await mkdtemp(join(tmpdir(), "crm-fixture-schema-"));
      const database = new DatabaseSync(":memory:");
      try {
        for (const i of insertion) {
          const directory = join(root, "prisma", "migrations", String(i).padStart(14, "0") + "_fixture");
          await mkdir(directory, { recursive: true });
          const select = i === 1 ? "SELECT 1 AS n" : `SELECT n+1 AS n FROM step_${i - 1}`;
          await writeFile(join(directory, "migration.sql"), `CREATE TABLE step_${i} AS ${select}`);
        }
        const name = "crm_website_browser_000000000001";
        // Provide the two MySQL metadata calls on a real isolated SQLite database.
        // Each migration must create its table through SQL before the next one can use it.
        const connection = { query: async sql => {
          if (sql === "SELECT DATABASE() AS name") return [[{ name }]];
          if (sql === "SHOW TABLES") return [database.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()];
          database.exec(sql);
        } };
        await migrateWebsiteFixture(connection, root, name);
        assert.deepEqual(sequence.map(i => database.prepare(`SELECT n FROM step_${i}`).get().n), sequence);
        const tables = database.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'").get();
        assert.equal(tables.n, count);
      } finally {
        database.close();
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});
