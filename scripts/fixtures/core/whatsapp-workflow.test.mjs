import assert from "node:assert/strict";
import test from "node:test";
import { advanceWhatsApp, reviewStamp } from "../../../src/lib/customer-mail/whatsapp-workflow.ts";

export const reviewFixture = () => ({ batch: "review-v1", revision: 1,
  checkedAt: "2026-12-07T05:00:00.000Z", sourceThrough: "2026-12-07T05:00:00.000Z",
  identity: "测试：人工核对档案与来源", scope: "测试快照，不涉及真实邮箱", finding: "已实质回复，等规格", next: "补规格", status: "customer_info",
  suggestedName: "测试业务员", suggestedUserId: "3", previous: { note: "旧摘要", need: "测试需求", next: "旧下一步" }, evidence: [],
  handoff: { state: "suggested", targetId: null, requestedBy: null, requestedAt: null, respondedBy: null, respondedAt: null, note: "" }, progress: null, dueAt: null });
const actor = { id: "2", manager: true }, sales = { id: "3", manager: false }, now = new Date("2026-12-07T06:00:00Z");
const request = { action: "request", stamp: "", targetId: "3", note: "核对报价", dueAt: null };

test("handoff nomination and self-acceptance do not claim contact or completion", () => {
  const requested = advanceWhatsApp(reviewFixture(), request, actor, now);
  assert.equal(requested.handoff.state, "requested");
  assert.equal(requested.progress, null);
  assert.throws(() => advanceWhatsApp(requested, { action: "accept", note: "代签" }, actor, now), /本人/);
  const accepted = advanceWhatsApp(requested, { action: "accept", note: "本人接手" }, sales, now);
  assert.equal(accepted.status, "customer_info");
  assert.equal(accepted.progress, null);
  assert.throws(() => advanceWhatsApp(accepted, request, actor, now), /已经接手/);
});

test("completion requires evidence and a contact timestamp cannot be synthesized or in the future", () => {
  const accepted = advanceWhatsApp(advanceWhatsApp(reviewFixture(), request, actor, now), { action: "accept", note: "接手" }, sales, now);
  const progress = { action: "progress", status: "resolved", note: "处理完成", proof: "", contactAt: null, channel: null, dueAt: null };
  assert.throws(() => advanceWhatsApp(accepted, progress, sales, now), /依据/);
  assert.throws(() => advanceWhatsApp(accepted, { ...progress, proof: "测试报价", channel: "邮件" }, sales, now), /渠道/);
  assert.throws(() => advanceWhatsApp(accepted, { ...progress, proof: "测试报价", channel: "邮件", contactAt: "2026-12-08T00:00:00Z" }, sales, now), /未来/);
  assert.equal(advanceWhatsApp(accepted, { ...progress, proof: "测试客户确认" }, sales, now).progress.contactAt, null);
});

test("rejected requests can be reviewed while unrelated actors and stale digests stay distinct", () => {
  assert.throws(() => advanceWhatsApp(reviewFixture(), request, sales, now), /管理员/);
  const requested = advanceWhatsApp(reviewFixture(), request, actor, now);
  const declined = advanceWhatsApp(requested, { action: "decline", note: "非我的项目" }, sales, now);
  assert.equal(declined.handoff.state, "declined");
  assert.equal(advanceWhatsApp(declined, request, actor, now).handoff.respondedAt, null);
  assert.notEqual(reviewStamp("one"), reviewStamp("two"));
});
