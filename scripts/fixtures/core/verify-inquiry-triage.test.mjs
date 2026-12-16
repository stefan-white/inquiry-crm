import test from "node:test";
import assert from "node:assert/strict";
import { maskForModel, modelHttpFailure } from "../../../src/lib/ai-model.ts";
import { modelInput, normalizeAnswer, pickCandidates, triageSettings } from "../../../src/lib/customer-mail/inquiry-triage.ts";
import { decisionsForView, mailReviewSeal, mergeReviews } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";
import { platformNotice, platformTemplate } from "../../../src/lib/customer-mail/platform-mail.ts";

const mkey = (n) => String(n).repeat(64).slice(0, 64);

test("provider failures retain a safe category and respect both retry-after formats", () => {
  const start = Date.UTC(2026, 0, 1);
  const quota = modelHttpFailure(429, "2.5", JSON.stringify({ error: { code: "insufficient_quota", message: "private detail" } }), start);
  assert.equal(quota.status, 429);
  assert.equal(quota.providerCode, "insufficient_quota");
  assert.equal(quota.retryAfterMs, 2500);
  assert.ok(!String(quota).includes("private detail"));
  const busy = modelHttpFailure(503, new Date(start + 6000).toUTCString(), "<html>upstream busy", start);
  assert.equal(busy.retryAfterMs, 6000);
  assert.equal(busy.providerCode, "");
  assert.equal(modelHttpFailure(400, undefined, '{"error":{"code":"a@example.invalid"}}', start).providerCode, "");
});

test("platform notices use the original message identity and preserve separate projects and buyers", () => {
  const original = { id: "10", box: "3", mid: "<seats@fixture.invalid>", sender: "notification@notice.alibaba.com",
    subject: "New message", text: "Buyer A asks for seats", html: null, at: new Date("2026-11-25T01:00:00Z"), to: [], kind: "inbox" };
  const a = platformNotice(original, "inbox");
  const mirror = platformNotice({ ...original, id: "95", to: { to: [] } }, "archive");
  assert.equal(a.mkey, mirror.mkey);
  assert.equal(a.seal, mirror.seal);
  assert.notEqual(a.mkey, platformNotice({ ...original, mid: "<B@fixture.invalid>", text: "Buyer B asks for seats" }, "inbox").mkey);
  assert.notEqual(a.mkey, platformNotice({ ...original, mid: "<A-new@fixture.invalid>", text: "Buyer A asks for a conveyor" }, "inbox").mkey);
  assert.notEqual(a.seal, platformNotice({ ...original, text: "Changed message" }, "inbox").seal);
  assert.equal(platformNotice({ ...original, sender: "me@alibaba.com.example.invalid" }, "inbox"), null);
  assert.equal(platformNotice({ ...original, sender: "notify@buyer.made-in-china.com" }, "inbox").source, "中国制造网");
  assert.equal(platformTemplate("Inquiry was reassigned").excluded, true);
  assert.equal(platformTemplate("账单通知").excluded, true);
  assert.equal(platformTemplate("未知平台主题").excluded, false);
  const quota = { ...original, sender:"alisourcepro@service.alibaba.com", subject:"您有即将过期的报价权益，请尽快使用",
    text:"您本月还有 10 条报价权益将于 72 小时内过期，请尽快使用。" };
  assert.equal(platformNotice(quota,"inbox").template.excluded,true);
  assert.equal(platformNotice({...quota,text:"Please quote 10 seats"},"inbox").template.excluded,false);
  assert.equal(platformNotice({...quota,sender:original.sender},"inbox").template.excluded,false);
  const summary = platformNotice({...original, sender:"feedback@email.alibaba.com",
    subject:"You received new messages from buyers yesterday. Please check your messages",
    text:"A and B sent you messages yesterday."},"inbox");
  assert.equal(summary.summary,true);
  assert.equal(summary.template.excluded,false);
});
const piece = (author, text, extra = {}) => ({
  signal: null,
  proof: { at: "2026-11-25T15:00:00.000Z", refs: [] },
  label: "",
  author: { author, occurrence: "直接来信", text, signature: "", company: null },
  ...extra,
});
const row = (n, peer, text, extra) => ({
  src: "inbox", id: String(n), box: "3", mkey: mkey(n % 10), at: "2026-11-25T15:0" + n + ":00.000Z", peer,
  data: JSON.stringify(piece(peer, text, extra)),
});

test("candidates skip rule hits, automatic senders, decided seals and keep the earliest copy", () => {
  const rows = [
    row(1, "buyer@example.invalid", "We need 30 skids"),
    row(1 + 10, "buyer@example.invalid", "We need 30 skids"), // same mkey+peer, later
    row(2, "noreply@example.invalid", "Your invoice"),
    row(3, "ruled@example.invalid", "Please quote"),
    row(4, "done@example.invalid", "Old question"),
    row(5, "other@example.invalid", "Hello", { buyerRequest: "already found" }),
  ];
  const decided = new Set([mailReviewSeal(mkey(4), "done@example.invalid", "Old question")]);
  const picked = pickCandidates(rows, new Set([mkey(3) + "|ruled@example.invalid"]), decided);
  assert.deepEqual(picked.map((c) => c.id), ["1"]);
  assert.equal(pickCandidates(rows, new Set(), new Set(), mkey(4)).length, 1);
});

test("model input masks addresses, links, phones and secrets", () => {
  const c = { peer: "buyer@company.invalid", piece: piece("buyer@company.invalid",
    "Call +998 90 123 45 67 or mail ivan@company.invalid, see https://example.invalid/x token: abc123 " + "x".repeat(3000)) };
  const input = modelInput(c, "RFQ from ivan@company.invalid", "运营公共邮箱");
  const all = JSON.stringify(input);
  assert.ok(!/ivan@|https:|123 45 67|abc123/.test(all));
  assert.equal(input.sender_domain, "company.invalid");
  assert.ok(input.text.length <= 1500);
  assert.equal(maskForModel("Order 30 units in 2026"), "Order 30 units in 2026");
});

test("answers are clamped and an inquiry always carries a need", () => {
  const base = { reason: " r ", title: "T｜x", need: null, next_step: null, company: null, country: null, product: null, quantity: null };
  const v = normalizeAnswer({ ...base, verdict: "inquiry", confidence: 3 });
  assert.equal(v.confidence, 1);
  assert.equal(v.need, "T｜x");
  assert.equal(v.reason, "r");
  assert.equal(normalizeAnswer({ ...base, verdict: "uncertain", confidence: -1 }).confidence, 0);
});

test("manual review beats AI, AI inquiries are included, uncertain is separate", () => {
  const d = (seal, verdict, m) => ({ seal, mkey: m, verdict, peer: "p", src: "inbox", sourceId: "1", accountId: "1",
    occurredAt: "", confidence: 1, reason: "", title: null, need: "n", nextStep: null, company: null, country: null, product: null, quantity: null });
  const manual = new Map([["s1", { owner: "1", mkey: mkey(1), seal: "s1", action: "exclude", note: "no" }]]);
  const merged = mergeReviews(manual, [d("s1", "inquiry", mkey(1)), d("s2", "inquiry", mkey(2)), d("s3", "uncertain", mkey(3)), d("s4", "not_inquiry", mkey(4))]);
  assert.deepEqual(merged.includedKeys, [mkey(2)]);
  assert.equal(merged.ai.has("s1"), false);
  assert.deepEqual(merged.uncertain.map((x) => x.seal), ["s3"]);
});

test("triage is off by default with conservative limits", () => {
  const saved = { ...process.env };
  for (const k of ["CRM_INQUIRY_AI", "CRM_INQUIRY_AI_DAILY_LIMIT", "CRM_INQUIRY_AI_PER_RUN", "CRM_INQUIRY_AI_SINCE"]) delete process.env[k];
  try {
    const s = triageSettings(new Date("2026-11-26T03:00:00Z"));
    assert.equal(s.enabled, false);
    assert.equal(s.dailyLimit, 40);
    assert.equal(s.perRun, 5);
    assert.equal(s.since, "2026-11-25T16:00:00.000Z");
  } finally {
    Object.assign(process.env, saved);
  }
});

test("display views retain manual inclusions and request uncertain originals only for followups", () => {
  const decisions = ["not_inquiry", "uncertain", "inquiry", "not_inquiry", "inquiry"].map((verdict, i) => ({ seal: String(i), verdict }));
  const manual = new Map([["3", { action: "include" }], ["4", { action: "exclude" }]]);
  assert.deepEqual(decisionsForView(manual, decisions, "inquiries").map(d => d.seal), ["2", "3"]);
  assert.deepEqual(decisionsForView(manual, decisions, "followups").map(d => d.seal), ["1", "2", "3"]);
  assert.deepEqual(decisionsForView(manual, decisions, "all"), decisions);
});

test("only a substantiated repeat from the same sender within 7 days is collapsed", async () => {
  const { collapseAiRepeats, requestFingerprint } = await import("../../../src/lib/customer-mail/inquiry-repeats.ts");
  const wording = "Our assembly plant requires thirty steel transfer skids to match drawing SR42 for the new paint shop.";
  const item = (peer, at, decidedBy, kind = "邮件询盘", text = wording) =>
    ({ peer, at, decidedBy, kind, requestFingerprint: requestFingerprint(text) });
  const kept = collapseAiRepeats([
    item("a@x.invalid", "2026-11-25T15:14:26Z", "ai", "网站表单"),
    item("a@x.invalid", "2026-11-25T15:12:59Z", "ai"),
    item("a@x.invalid", "2026-11-25T15:13:20Z", "ai", "邮件询盘", wording.replace("thirty", "six")),
    item("a@x.invalid", "2026-12-02T15:12:59Z", "ai"),
    item("b@x.invalid", "2026-11-25T10:00:00Z", "rule"),
    item("b@x.invalid", "2026-11-25T11:00:00Z", "rule"),
  ]);
  assert.deepEqual(kept.map((i) => i.peer + "@" + i.at), [
    "b@x.invalid@2026-11-25T10:00:00Z", "b@x.invalid@2026-11-25T11:00:00Z",
    "a@x.invalid@2026-11-25T15:12:59Z", "a@x.invalid@2026-11-25T15:13:20Z", "a@x.invalid@2026-12-02T15:12:59Z",
  ]);
  for (const text of ["Please send price", wording + "〔略〕", wording + "〔敏感信息已隐藏〕", "a".repeat(180)]) {
    assert.equal(requestFingerprint(text), "");
    assert.equal(collapseAiRepeats([item("a", "2026-11-01", "ai", "邮件询盘", text),
      item("a", "2026-11-02", "ai", "邮件询盘", text)]).length, 2);
  }
  const request = item("a", "2026-11-01", "ai");
  const a = { ...request, originalSubject: "Tender A" };
  const b = { ...request, originalSubject: "Tender B", at: "2026-11-02" };
  const form = { ...request, kind:"网站表单", at:"2026-11-03" };
  assert.deepEqual(collapseAiRepeats([a, b, form]), [a, b, form]);
  assert.equal(collapseAiRepeats([{ ...form, at:"2026-10-31" }, a, b]).length, 2);
});

test("an AI repeat naming the same customer from another address is not counted twice", async () => {
  const { aiCustomer, collapseAiRepeats } = await import("../../../src/lib/customer-mail/inquiry-repeats.ts");
  assert.equal(aiCustomer("示例国 DemoBuyer｜询价12台检测支架"), "示例国 demobuyer");
  assert.equal(aiCustomer("客户待核实｜座椅"), "");
  const item = (peer, at, title) => ({ peer, at, decidedBy: "ai", kind: "邮件询盘", aiCustomer: aiCustomer(title), requestFingerprint:"same-complete-wording" });
  const kept = collapseAiRepeats([
    item("direct@x.invalid", "2026-11-25T15:12:59Z", "示例国 DemoBuyer｜询价12台检测支架"),
    item("form@y.invalid", "2026-11-25T15:14:26Z", "示例国 DemoBuyer｜询价12台检测支架"),
    item("other@z.invalid", "2026-11-25T16:00:00Z", "客户待核实｜座椅"),
    item("again@z.invalid", "2026-11-25T17:00:00Z", "客户待核实｜座椅"),
  ]);
  assert.deepEqual(kept.map((i) => i.peer), ["direct@x.invalid", "other@z.invalid", "again@z.invalid"]);
});

test("triage usage reports fixed categories without raw transport or customer details", async () => {
  const { triageFailureKey } = await import("../../../src/lib/customer-mail/inquiry-triage.ts");
  const { summarizeUsage } = await import("../../../src/lib/customer-mail/inquiry-usage.ts");
  const privateText = "private fixture reference";
  for (const status of [401, 403, 429, 503])
    assert.equal(triageFailureKey(modelHttpFailure(status, undefined, privateText)), "http_" + status);
  assert.equal(triageFailureKey(Object.assign(new Error(privateText), { code:"ENOTFOUND" })), "network");
  assert.equal(triageFailureKey(Object.assign(new Error(privateText), { code:"ABORT_ERR", cause:new DOMException("expired", "TimeoutError") })), "timeout");
  assert.equal(triageFailureKey(new SyntaxError(privateText)), "response");
  assert.equal(triageFailureKey(new Error(privateText)), "unknown");
  const legacy = { day:"2026-12-01", requests:8, ok:3, failed:5, input:0, output:0, failures:{privateSeal:5} };
  assert.deepEqual(summarizeUsage(legacy).reasons, [{category:"原因未记录",count:5}]);
  const summary = summarizeUsage({...legacy, failureCounts:{http_401:1, http_429:2, persistence:1, [privateText]:1}});
  assert.deepEqual(summary.reasons, [
    {category:"认证或权限失败",httpStatus:401,count:1}, {category:"额度或限流",httpStatus:429,count:2},
    {category:"判定结果写入失败",count:1}, {category:"原因未记录",count:1},
  ]);
  assert(!JSON.stringify(summary).includes("private"));
});
