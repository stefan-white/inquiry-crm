import "../../website-test-loader.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import mysql from "mysql2/promise";
import { checkCandidate, fixtureDatabase, verifyFixtureServer } from "../../candidate-guard.mjs";

checkCandidate();
const source = fixtureDatabase(process.env.CRM_CORE_TEST_DATABASE_URL);
const database = "crm_test_wa_" + randomBytes(6).toString("hex");
const admin = await mysql.createConnection({ uri: source.href, multipleStatements: true });
await verifyFixtureServer(admin);
const target = new URL(source);
target.pathname = "/" + database;
process.env.DATABASE_URL = target.href;
let prisma;
try {
  await admin.query("CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci", [database]);
  await admin.query("USE ??", [database]);
  for (const migration of fs.readdirSync("prisma/migrations", { withFileTypes: true }).filter(row => row.isDirectory()).map(row => row.name).sort())
    await admin.query(fs.readFileSync("prisma/migrations/" + migration + "/migration.sql", "utf8"));
  ({ prisma } = await import("../../../src/lib/prisma.ts"));
  const { refreshReviewedWhatsApp } = await import("../../../src/lib/customer-mail/whatsapp-refresh.ts");
  const { whatsAppWorklist, changeWhatsAppFollowup } = await import("../../../src/lib/customer-mail/whatsapp-followup.ts");
  const { reviewStamp } = await import("../../../src/lib/customer-mail/whatsapp-workflow.ts");
  const { getTeamUserContext } = await import("../../../src/lib/team-permissions.ts");
  const { contactStates } = await import("../../../src/lib/customers/timeline.ts");
  for (const [id, teamRole] of [[2n, "owner"], [3n, "sales"], [4n, "sales"]]) await prisma.user.create({ data: {
    id, username: "wa_fixture_" + id, passwordHash: "unusable-fixture-hash", email: "wa" + id + "@example.invalid", teamRole } });
  const actor = id => ({ userId: String(id), username: "fixture", email: "fixture@example.invalid", role: "user" });
  const owner = actor(2), sales = actor(3), other = actor(4);
  await prisma.customer.create({ data: { id: 11n, userId: 2n, ownerId: 2n, customerName: "[TEST] WhatsApp fixture", status: "新客户" } });
  const original = { note: "旧摘要", need: "测试需求", next: "旧下一步", mailStatus: "本次仅见 WhatsApp", historical: false,
    proofs: [{ label: "运营私有原件", href: "/dashboard/mail/archive?id=987" }], firstOther: null, messageIds: [], originals: ["测试原文"], matches: [] };
  const key = "WA-" + "a".repeat(28);
  const lead = await prisma.lead.create({ data: { userId: 2n, customerId: 11n, sourceType: "whatsapp", leadNo: key,
    title: "[TEST] WhatsApp", remark: JSON.stringify(original) } });
  await prisma.customerActivity.create({ data: { userId: 2n, customerId: 11n, activityType: "whatsapp", relatedType: "whatsapp", relatedId: lead.id,
    title: "测试客户催促", occurredAt: new Date("2026-12-06T00:00:00Z") } });
  const phaseOne = { batch: "review-v1", revision: 1, checkedAt: "2026-12-07T05:00:00.000Z", sourceThrough: "2026-12-07T05:00:00.000Z",
    identity: "人工核实测试关联", scope: "合成测试", finding: "已有实质回复", next: "等资料", status: "customer_info", suggestedName: "测试销售", suggestedUserId: "3",
    previous: { note: original.note, need: original.need, next: original.next }, evidence: [],
    handoff: { state: "suggested", targetId: null, requestedBy: null, requestedAt: null, respondedBy: null, respondedAt: null, note: "" }, progress: null, dueAt: null };
  const row = { key, title: lead.title, customerId: "11", firstAt: lead.createdAt.toISOString(), baseStamp: reviewStamp(lead.remark),
    review: { ...original, note: "已实质回复", next: "等资料", phaseOne } };
  const refresh = rows => prisma.$transaction(tx => refreshReviewedWhatsApp(tx, 2n, rows), { isolationLevel: "Serializable" });
  const customerBefore = await prisma.customer.findUnique({ where: { id: 11n } });
  await assert.rejects(refresh([row, { ...row, key: "WA-" + "b".repeat(28), customerId: "12" }]), /待关联/);
  assert.equal((await prisma.lead.findUnique({ where: { id: lead.id } })).remark, lead.remark);
  assert.deepEqual(await refresh([row]), { updated: 1, pending: 0, unchanged: 0 });
  assert.deepEqual(await refresh([row]), { updated: 0, pending: 0, unchanged: 1 });
  assert.equal(await prisma.customerActivity.count({ where: { activityType: "whatsapp_review" } }), 1);
  assert.deepEqual(await prisma.customer.findUnique({ where: { id: 11n } }), customerBefore);
  assert.equal((await contactStates([customerBefore])).get(11n).lastManualAt, null);
  console.log("PASS WhatsApp refresh is atomic, replay-safe and preserves owners and contact dates");
  const stamp = async () => reviewStamp((await prisma.lead.findUnique({ where: { id: lead.id } })).remark);
  const request = { action: "request", stamp: await stamp(), targetId: "3", note: "测试接手请求", dueAt: null };
  await assert.rejects(changeWhatsAppFollowup(other, lead.id, request));
  const results = await Promise.allSettled([changeWhatsAppFollowup(owner, lead.id, request), changeWhatsAppFollowup(owner, lead.id, request)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const salesRows = await whatsAppWorklist(await getTeamUserContext(sales));
  assert.equal(salesRows.items.length, 1);
  assert.deepEqual(salesRows.items[0].proofs, []);
  assert.equal(salesRows.items[0].customerHref, null);
  assert.equal((await whatsAppWorklist(await getTeamUserContext(other))).items.length, 0);
  await assert.rejects(changeWhatsAppFollowup(owner, lead.id, { action: "accept", stamp: await stamp(), note: "运营代签" }), /本人/);
  await changeWhatsAppFollowup(sales, lead.id, { action: "accept", stamp: await stamp(), note: "本人确认接手" });
  assert.equal((await contactStates([customerBefore])).get(11n).lastManualAt, null);
  assert.deepEqual(await prisma.customer.findUnique({ where: { id: 11n } }), customerBefore);
  assert.equal(await prisma.customerCollaborator.count(), 0);
  console.log("PASS WhatsApp concurrent requests, self-receipts and source permissions");
  await assert.rejects(refresh([{ ...row, baseStamp: await stamp() }]), /不能覆盖/);
  const progress = { action: "progress", stamp: await stamp(), status: "resolved", note: "已交付测试方案", proof: "", contactAt: null, channel: null, dueAt: null };
  await assert.rejects(changeWhatsAppFollowup(sales, lead.id, progress), /依据/);
  await changeWhatsAppFollowup(sales, lead.id, { ...progress, status: "customer_info", proof: "内部准备完成" });
  assert.equal((await contactStates([customerBefore])).get(11n).lastManualAt, null);
  await changeWhatsAppFollowup(sales, lead.id, { ...progress, stamp: await stamp(), proof: "测试邮件证据", contactAt: "2026-12-07T01:00:00.000Z", channel: "邮件" });
  assert.equal((await contactStates([customerBefore])).get(11n).lastManualAt, "2026-12-07T01:00:00.000Z");
  assert.equal(await prisma.followupRecord.count(), 0);
  assert.equal(await prisma.inquiryTouch.count(), 0);
  console.log("PASS WhatsApp result evidence and actual contact timestamps are separate from workflow updates");
  const pendingKey = "WA-" + "c".repeat(28);
  assert.deepEqual(await refresh([{ ...row, key: pendingKey, baseStamp: null, customerId: null }]), { updated: 0, pending: 1, unchanged: 0 });
  const pending = await prisma.lead.findUnique({ where: { leadNo: pendingKey } });
  assert.equal(pending.customerId, null);
  assert.equal(await prisma.customer.count(), 1);
  await assert.rejects(changeWhatsAppFollowup(owner, pending.id, { action: "link", stamp: reviewStamp(pending.remark), customerId: "11", note: "同公司不能自动合并" }), /不能自动合并/);
  const targetCustomer = await prisma.customer.create({ data: { userId: 2n, ownerId: 2n, customerName: "[TEST] Verified identity" } });
  await changeWhatsAppFollowup(owner, pending.id, { action: "link", stamp: reviewStamp(pending.remark), customerId: String(targetCustomer.id), note: "客户明确确认测试邮箱与号码" });
  assert.deepEqual(await prisma.customer.findUnique({ where: { id: targetCustomer.id } }), targetCustomer);
  assert.equal((await prisma.lead.findUnique({ where: { id: pending.id } })).customerId, targetCustomer.id);
  console.log("PASS WhatsApp pending identities require explicit linking without customer creation or reassignment");
} finally {
  await prisma?.$disconnect();
  await admin.query("DROP DATABASE IF EXISTS ??", [database]);
  await admin.end();
}
