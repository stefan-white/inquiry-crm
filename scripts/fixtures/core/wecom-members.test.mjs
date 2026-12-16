import "../../website-test-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findMember, audit } from "../../../src/lib/wecom.ts";

test("three distinct members share one account while audit and revocation remain individual", async () => {
  const dir = await mkdtemp(join(tmpdir(), "crm-wecom-"));
  const before = process.env.CRM_WECOM_MEMBERS;
  const file = join(dir, "members.json");
  process.env.CRM_WECOM_MEMBERS = file;
  try {
    const members = Object.fromEntries(["a","b","c"].map(name => [name, { name, userId: "2" }]));
    await writeFile(file, JSON.stringify(members));
    for (const id of Object.keys(members)) {
      const member = await findMember(id);
      assert.equal(member.userId, "2");
      await audit(member, { action: "test" });
    }
    const events = (await readFile(join(dir, "wecom-operations.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.map(e => e.memberId), ["a","b","c"]);
    delete members.b;
    await writeFile(file, JSON.stringify(members));
    assert.equal(await findMember("b"), null);
    assert.equal(await findMember("toString"), null);
    assert.equal((await findMember("c")).userId, "2");
  } finally {
    if (before === undefined) delete process.env.CRM_WECOM_MEMBERS;
    else process.env.CRM_WECOM_MEMBERS = before;
    await rm(dir, { recursive: true, force: true });
  }
});
