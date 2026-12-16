import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getCustomerAccessWhere, getTeamUserContext, ownedCustomerWhere } from "../../../src/lib/team-permissions.ts";
import { ImapFlow } from "imapflow";
import { createMailSyncJob, listMailSyncJobs, startMailSyncJob } from "../../../src/lib/imap/sync.ts";

export async function verifyHistoricalWorkflows({ api, cookie, db, box, userId, passed }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  await verifyOwnershipScopes(db, userId);
  passed("ownership and visibility follow the current assignee, legacy owner and active collaboration across transferred and deleted customers");
  const account = { userId, accountId: box };
  const jobRow = id => db.mailSyncJob.findUniqueOrThrow({ where: { id } });
  const clock = Date.now();
  const cases = [];
  for (const [status, minutes] of [["queued", 10], ["running", 45], ["success", 45], ["failed", 45]]) {
    for (const offset of [-1, 0, 1]) {
      const row = await db.mailSyncJob.create({ data: { ...account, status, updatedAt: new Date(clock - minutes * 60_000 - offset) } });
      cases.push({ id: row.id, before: status, expected: offset > 0 && ["queued", "running"].includes(status) ? "failed" : status });
    }
  }
  const now = mock.method(Date, "now", () => clock);
  try {
    await listMailSyncJobs(account);
    for (const { id, before, expected } of cases) {
      const row = await jobRow(id);
      assert.equal(row.status, expected);
      assert.equal(row.finishedAt?.getTime() ?? null, before === expected ? null : clock);
    }
  } finally {
    now.mock.restore();
    await db.mailSyncJob.deleteMany({ where: { id: { in: cases.map(c => c.id) } } });
  }

  // Hold the synthetic transport in place while the real worker timer updates its MySQL row.
  const { job } = await createMailSyncJob(account);
  const id = BigInt(job.id);
  const locked = Promise.withResolvers(), released = Promise.withResolvers();
  const lock = mock.method(ImapFlow.prototype, "getMailboxLock", async () => {
    locked.resolve();
    await released.promise;
    return { release() {} };
  });
  mock.timers.enable({ apis: ["setInterval"] });
  const running = startMailSyncJob(id);
  try {
    await Promise.race([locked.promise, running.then(() => { throw Error("worker ended before acquiring the fixture lock"); })]);
    const old = new Date(clock - 46 * 60_000);
    await db.mailSyncJob.update({ where: { id }, data: { updatedAt: old } });
    mock.timers.tick(30_000);
    for (let i = 0; i < 100 && +(await jobRow(id)).updatedAt === +old; i++) await delay(20);
    await listMailSyncJobs(account);
    assert.equal((await jobRow(id)).status, "running");
  } finally {
    released.resolve();
    try { await running; } finally { mock.timers.reset(); lock.mock.restore(); }
  }
  assert.equal((await jobRow(id)).status, "success");
  passed("queued/running expiry at -1/0/+1 ms, terminal jobs and a live 30-second worker heartbeat");

  const where = { accountId: box };
  const initial = await db.mailAccount.findUniqueOrThrow({ where: { id: box } });
  const marker = new Date("2024-02-29T16:00:00.000Z");
  const plan = { ...account, enabled: true, claim: randomUUID(), connectionVersion: initial.connectionVersion, enabledAt: marker,
    nextRunAt: marker, replayAt: marker, inboxAfter: 123n, sentAfter: 234, sentValidity: 19n };
  await db.collectionPlan.create({ data: plan });
  for (const cursor of [0, 1, 51]) {
    const before = await db.mailAccount.update({ where: { id: box }, data: { lastSyncUid: cursor, uidValidity: 17n, lastSyncAt: marker } });
    const password = randomUUID();
    await db.collectionPlan.update({ where, data: { claim: randomUUID(), failures: 2 } });
    const result = await api("/api/mail/accounts/" + box, cookie, "PUT", { password });
    assert.equal(result.status, 200);
    const updated = await db.mailAccount.findUniqueOrThrow({ where: { id: box } });
    const scheduled = await db.collectionPlan.findUniqueOrThrow({ where });
    assert.equal(updated.connectionVersion, before.connectionVersion + 1);
    assert.equal(updated.archiveGeneration, before.archiveGeneration);
    assert.equal(updated.uidValidity, 17n);
    assert.equal(updated.lastSyncUid, cursor);
    assert.deepEqual(updated.lastSyncAt, marker);
    assert.deepEqual([scheduled.connectionVersion, scheduled.enabled, scheduled.claim, scheduled.failures, scheduled.result],
      [updated.connectionVersion, true, null, 0, "waiting"]);
    assert.deepEqual([scheduled.enabledAt, scheduled.replayAt, scheduled.inboxAfter, scheduled.sentValidity, scheduled.sentAfter],
      [marker, marker, 123n, 19n, 234]);
    const connect = mock.method(ImapFlow.prototype, "connect", async function () {
      assert.ok(this.options.auth.pass === password, "the worker must use the replacement credential");
      this.mailbox = { uidNext: cursor + 1, uidValidity: 17n, exists: 0 };
    });
    try {
      await db.collectionPlan.update({ where, data: { claim: randomUUID() } });
      const next = await createMailSyncJob({ ...account, collection: true });
      await startMailSyncJob(BigInt(next.job.id));
      const done = await jobRow(BigInt(next.job.id));
      assert.equal(done.status, "success", done.errorMessage);
      assert.equal(done.fetchMode, "incremental");
      assert.equal(done.lastSeenUid, cursor);
      assert.equal(connect.mock.callCount(), 1);
    } finally { connect.mock.restore(); }
  }
  passed("same-target credential rotation retains collection and its cursors through the next authenticated incremental job");

  const customer = await db.customer.create({ data: { userId, ownerId: userId, customerName: "Fixture validation" } });
  const record = await db.followupRecord.create({ data: { userId, customerId: customer.id, followupAt: marker } });
  const counts = () => Promise.all([db.customer.count(), db.followupRecord.count(), db.customerActivity.count()]);
  const beforeCounts = await counts();
  for (const [url, method, key, valid] of [
    ["/api/customers", "POST", "customerName", {}],
    ["/api/customers/" + customer.id, "PUT", "customerName", {}],
    ["/api/followups", "POST", "content", { customerId: String(customer.id), followupAt: marker.toISOString() }],
    ["/api/followups/" + record.id, "PUT", "content", {}],
  ]) {
    for (const bad of [42, false, [], {}]) {
      const response = await api(url, cookie, method, { ...valid, [key]: bad });
      assert.equal(response.status, 400);
      const error = await response.json();
      assert.equal(error.code, 400);
      assert.equal(error.data, null);
      assert.ok(typeof error.message === "string" && error.message.trim());
    }
  }
  assert.deepEqual(await counts(), beforeCounts);
  assert.deepEqual(await db.customer.findUniqueOrThrow({ where: { id: customer.id } }), customer);
  assert.deepEqual(await db.followupRecord.findUniqueOrThrow({ where: { id: record.id } }), record);
  passed("invalid field types on four customer and followup form endpoints return a validation message and preserve stored records");
}

async function verifyOwnershipScopes(db, creatorId) {
  const actors = [creatorId];
  for (const [name, role] of [["successor", "sales"], ["collaborator", "sales"], ["manager", "owner"]]) {
    const user = await db.user.create({ data: { username: "scope-" + name, email: name + "@scope.invalid",
      teamRole: role, passwordHash: "unused-in-fixture" } });
    actors.push(user.id);
  }
  const [, successor, collaborator, manager] = actors;
  const rows = [];
  for (const owner of [null, creatorId, successor]) {
    for (const deleted of [false, true]) {
      for (const participating of [false, true]) {
        const customer = await db.customer.create({ data: { userId: creatorId, ownerId: creatorId, customerName: "Scope fixture" } });
        await db.customer.update({ where: { id: customer.id }, data: { ownerId: owner, deletedAt: deleted ? new Date() : null } });
        await db.customerCollaborator.create({ data: { customerId: customer.id, userId: collaborator, deletedAt: participating ? null : new Date() } });
        rows.push({ id: customer.id, owner, deleted, participating });
      }
    }
  }
  for (const actor of actors) {
    const ctx = await getTeamUserContext({ userId: String(actor) }, db);
    assert.ok(ctx);
    const select = async scope => (await db.customer.findMany({
      where: { AND: [scope, { id: { in: rows.map(row => row.id) } }] }, select: { id: true }, orderBy: { id: "asc" },
    })).map(row => row.id);
    const owned = row => !row.deleted && (row.owner ?? creatorId) === actor;
    const visible = row => !row.deleted && (actor === manager || owned(row) || (actor === collaborator && row.participating));
    assert.deepEqual(await select(ownedCustomerWhere(actor)), rows.filter(owned).map(row => row.id));
    assert.deepEqual(await select(await getCustomerAccessWhere(ctx, db)), rows.filter(visible).map(row => row.id));
  }
  const ids = rows.map(row => row.id);
  await db.customerCollaborator.deleteMany({ where: { customerId: { in: ids } } });
  await db.customer.deleteMany({ where: { id: { in: ids } } });
  await db.user.deleteMany({ where: { id: { in: actors.slice(1) } } });
}
