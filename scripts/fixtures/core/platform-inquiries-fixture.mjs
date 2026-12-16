import assert from "node:assert/strict";
import { triageNewInquiries } from "../../../src/lib/customer-mail/inquiry-triage.ts";
import { readDailyInquiries, readMorningInquiries } from "../../../src/lib/customer-mail/daily.ts";
import { readFollowupWork } from "../../../src/lib/customer-mail/followup-work.ts";
import { recordMailReview } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { openReviewDatabase } from "../../../src/lib/customer-mail/store.ts";
import { directBriefingEvents } from "../../../src/lib/customer-mail/briefing.ts";
import { platformCandidates } from "../../../src/lib/customer-mail/platform-mail.ts";
import { platformDayDetails, platformReviewDay, readPlatformReview } from "../../../src/lib/customer-mail/platform-review.ts";
import { morningTriage } from "../../../src/lib/customer-mail/morning-operations.ts";
import { insertAiDecision, PLATFORM_PROMPT_VERSION } from "../../../src/lib/customer-mail/inquiry-ai-store.ts";
import { createHash } from "node:crypto";

export async function platformInquiriesFixture({ owner, pub, manager, individual, mail, archive, deposit, passed, db }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  const date = "2025-02-03", since = date + "T00:00:00+08:00", now = new Date(date + "T14:00:00+08:00");
  const originals = ["Buyer Alpha needs seats", "Buyer Beta needs seats", "Buyer Alpha needs a conveyor", "Unclear business question"].map((text, i) => ({
    ...mail(9210 + i, i === 1 ? "notices@made-in-china.com" : "notifications@notice.alibaba.com", pub, text + ". Contact fixture@example.invalid", "New message from buyer"),
    receivedAt: new Date(date + "T0" + (6 + i) + ":00:00+08:00"),
  }));
  const quota = {...mail(9298,"alisourcepro@service.alibaba.com",pub,"您本月还有 12 条报价权益将于 24 小时内过期，请尽快使用。","您有即将过期的报价权益，请尽快使用"),
    receivedAt:new Date(date+"T06:30:00+08:00")};
  await deposit(pub, [originals[0],quota]);
  await archive(pub, quota);
  await archive(pub, originals[0]);
  const second = await archive(pub, originals[1], "custom");
  await archive(pub, originals[2], "archive");
  await archive(pub, originals[3], "custom");
  const direct = { ...mail(9215, "alpha@customer.invalid", pub, "Please quote an assembly line for our plant.", "Alibaba buyer following up on the assembly line RFQ"), receivedAt: new Date(date + "T12:00:00+08:00") };
  await deposit(pub, [direct]);
  await archive(pub, direct);
  await syncOperations("increment", { pages: 500, work: 10000 });
  const before = await readDailyInquiries(manager, date);
  const exported = [];
  const preview = await triageNewInquiries({ platform: true, apply: false, since, now }, item => exported.push(item));
  const times = new Set(originals.map(m => m.receivedAt.toISOString()));
  const candidates = preview.owners.find(o => o.owner === String(owner.id)).list.filter(x => times.has(x.at));
  assert.equal(candidates.length, 4);
  assert.equal(new Set(candidates.map(x => x.mkey)).size, 4);
  assert.equal(candidates[0].src, "inbox");
  const unclassified = await platformReviewDay(manager,date);
  const details = await platformDayDetails(manager,date);
  assert.equal(details.filter(item=>item.quota).length,1);
  assert.deepEqual(details.filter(item=>!item.quota),unclassified);
  assert.deepEqual(await platformDayDetails(individual,date),[]);
  assert.ok(!exported.some(item=>item.input.subject.includes("报价权益")));
  assert.equal(unclassified.length,4);
  assert.equal(unclassified.filter(item=>item.href.startsWith("/dashboard/mail/evidence?")).length,1);
  assert.ok(!JSON.stringify(unclassified).includes("fixture@example.invalid"));
  assert.deepEqual(await platformReviewDay(individual,date),[]);
  const cutoff = new Date(date+"T09:00:00+08:00");
  assert.equal((await readPlatformReview(manager,new Date(+cutoff-86400000),cutoff)).length,3);
  const platformPoint = (await morningTriage(manager,new Date(+cutoff-86400000),cutoff)).find(item=>item.title==="平台待核 3 封");
  assert.equal(platformPoint.references[0].href,"/dashboard/operations/mail-analysis?date="+date+"#platform-review");
  const mirrored = await db.mailMessage.findFirstOrThrow({where:{accountId:pub.id,messageId:originals[0].messageId}});
  const movedAt = new Date("2025-02-04T00:00:00+08:00");
  try {
    await db.mailMessage.update({where:{id:mirrored.id},data:{deliveryAt:movedAt,updatedAt:mirrored.updatedAt}});
    assert.equal((await platformReviewDay(manager,date)).length,3);
    const nextDay = await platformReviewDay(manager,"2025-02-04");
    assert.equal(nextDay.length,1);
    assert.equal(nextDay[0].at,movedAt.toISOString());
    assert.ok(nextDay[0].href.includes("id="+mirrored.id+"&"));
  } finally {
    await db.mailMessage.update({where:{id:mirrored.id},data:{deliveryAt:mirrored.deliveryAt,updatedAt:mirrored.updatedAt}});
  }
  passed("platform receipts use the current inbox date across midnight and separate account quota reminders from buyer notices");
  const snapshot = exported.filter(x => times.has(x.at));
  assert.deepEqual(snapshot.map(x => x.mkey), candidates.map(x => x.mkey));
  assert.ok(snapshot.every(x => x.input.occurrence === "平台询盘通知" && !("body" in x) && !("piece" in x)));
  assert.ok(!JSON.stringify(snapshot).includes("fixture@example.invalid"));
  const ordinary = await triageNewInquiries({ apply: false, since, now });
  assert.ok(!ordinary.owners.flatMap(o => o.list).some(x => candidates.some(c => x.mkey === c.mkey)));
  let calls = 0;
  const classify = async (input) => {
    calls++;
    assert.equal(input.occurrence, "平台询盘通知");
    assert.ok(!JSON.stringify(input).includes("fixture@example.invalid"));
    const buyer = input.text.includes("Buyer Beta") ? "Beta" : "Alpha";
    const product = input.text.includes("conveyor") ? "conveyor" : "seats";
    return { data: { verdict: input.text.includes("Unclear") ? "uncertain" : "inquiry", confidence: 0.99, reason: "Fixture buyer request",
      title: "Platform " + buyer + "｜" + product, need: "Fixture " + product + " request", next_step: "Confirm quantity",
      company: null, country: null, product, quantity: null }, usage: { input: 10, output: 5 }, model: "fixture" };
  };
  const apply = { platform: true, apply: true, since, now, limit: 1, classify };
  await assert.rejects(triageNewInquiries(apply), /指定一封/);
  await assert.rejects(triageNewInquiries({ ...apply, onlyMkey: candidates[0].mkey }, () => {}), /仅用于预览/);
  for (const c of candidates) await triageNewInquiries({ ...apply, onlyMkey: c.mkey });
  const repeated = await triageNewInquiries({ ...apply, onlyMkey: candidates[0].mkey });
  assert.equal(calls, 4);
  assert.deepEqual(await platformReviewDay(manager,date),[]);
  passed("unclassified platform notices stay separate from inquiries, deduplicate inbox mirrors, obey the 09:00 window and disappear when judged");
  assert.equal(repeated.usage.requests, preview.usage.requests + 4);
  const directDay = await readDailyInquiries(manager, date);
  assert.equal(directDay.total, before.total);
  assert.ok(directDay.rows.some(r => r.originalMessageId === direct.messageId && r.source === "客户直接来信"));
  assert.ok(directDay.rows.every(r => !r.key.startsWith("platform/")));
  const platformDay = () => readDailyInquiries(manager, date, undefined, {channel:"platform"});
  const day = await platformDay();
  const rows = day.rows.filter(r => r.key.startsWith("platform/"));
  assert.equal(day.total, 3);
  assert.deepEqual(directDay.channelCounts, {direct: before.total, platform: 3});
  assert.deepEqual(day.channelCounts, directDay.channelCounts);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(r => r.decidedBy === "ai"));
  assert.deepEqual(rows.map(r => r.source).sort(), ["中国制造网", "阿里巴巴国际站", "阿里巴巴国际站"].sort());
  const morning = await readMorningInquiries(manager, new Date(since), now, {channel:"direct", includeWhatsApp:true});
  assert.deepEqual(morning.items.filter(r => r.kind !== "转发线索").map(r => r.key).sort(), directDay.rows.map(r => r.key).sort());
  const board = await readFollowupWork(manager, { queue: "all", q: "Platform", channel:"platform" }, now);
  assert.deepEqual(board.items.map(r => r.source).sort(), rows.map(r => r.href).sort());
  assert.ok(board.items.every(r => r.when === date && /阿里巴巴国际站|中国制造网/.test(r.receivedVia)));
  const platformTasks = await readFollowupWork(manager,{queue:"decisions",channel:"platform"},now);
  const directTasks = await readFollowupWork(manager,{queue:"decisions"},now);
  assert.ok(platformTasks.items.some(t => t.peer === "platform:alibaba" && t.review));
  assert.ok(directTasks.items.every(t => !t.peer?.startsWith("platform:")));
  assert.equal((await readDailyInquiries(individual, date, undefined, {channel:"platform"})).total, 0);
  const beta = rows.find(r => r.title === "Platform Beta｜seats");
  const conveyor = rows.find(r => r.title === "Platform Alpha｜conveyor");
  await recordMailReview({ owner: String(owner.id), ...beta.review, action: "include", note: "Manually confirmed seats" });
  await recordMailReview({ owner: String(owner.id), ...conveyor.review, action: "exclude", note: "Existing project" });
  const reviewed = await platformDay();
  assert.equal(reviewed.rows.find(r => r.key === beta.key)?.decidedBy, "manual");
  assert.equal(reviewed.rows.find(r => r.key === beta.key)?.need, "Manually confirmed seats");
  assert.ok(!reviewed.rows.some(r => r.key === conveyor.key));
  await db.mailFolderMessage.update({ where: { id: second.id }, data: { text: "Changed fixture original" } });
  const final = await platformDay();
  assert.ok(!final.rows.some(r => r.key === beta.key), "a manual decision still requires the current original");
  const kept = final.rows.find(r => r.key === "platform/" + candidates[0].mkey);
  assert.ok(kept);
  const current = await db.mailMessage.findFirstOrThrow({
    where: { accountId: pub.id, messageId: originals[0].messageId },
    select: { id: true, deliveryAt: true, updatedAt: true },
  });
  const platformReceipt = new Date("2025-02-04T00:00:05+08:00");
  try {
    await db.mailMessage.update({ where: { id: current.id }, data: { deliveryAt: platformReceipt, updatedAt: current.updatedAt } });
    assert.ok(!(await platformDay()).rows.some(row => row.key === kept.key));
    const shifted = await readDailyInquiries(manager, "2025-02-04", undefined, { channel: "platform" });
    const moved = shifted.rows.find(row => row.key === kept.key);
    assert.equal(shifted.total, final.total);
    assert.equal(moved.at, platformReceipt.toISOString());
    assert.equal(moved.href, kept.href);
    assert.deepEqual(moved.review, kept.review);
    const report = await readMorningInquiries(manager, new Date(since), now, { channel: "platform" });
    assert.ok(report.items.some(row => row.key === kept.key && row.at === originals[0].receivedAt.toISOString()));
  } finally {
    await db.mailMessage.update({ where: { id: current.id }, data: { deliveryAt: current.deliveryAt, updatedAt: current.updatedAt } });
  }
  const blocked = { ...originals[0], uid: 9231, messageId: "<Mark@fixture.invalid>", receivedAt: now };
  await deposit(pub, [blocked]);
  const original = await db.mailMessage.findFirstOrThrow({ where: { accountId: pub.id, messageId: blocked.messageId }, select: { id: true } });
  await db.mailRuleReview.update({ where: { messageId: original.id }, data: { hitRules: ["manual_spam"] } });
  const copy = await archive(pub, { ...blocked, fromAddress: " " + blocked.fromAddress.toUpperCase() + " " });
  const caseVariant = await archive(pub, { ...blocked, uid: 9232, messageId: "<mark@fixture.invalid>" });
  const otherSender = await archive(pub, { ...blocked, uid: 9233, fromAddress: "buyer@notice.alibaba.com" });
  const check = await triageNewInquiries({ platform: true, apply: false, since: now.toISOString(), now });
  const keys = new Set(check.owners.flatMap(o => o.list.map(x => x.src + "/" + x.id)));
  assert.ok(!keys.has("inbox/" + original.id) && !keys.has("archive/" + copy.id));
  assert.ok(keys.has("archive/" + caseVariant.id) && keys.has("archive/" + otherSender.id));
  const peer = "alpha@customer.invalid";
  const events = [originals[0], direct].map(m => ({
    accountId: pub.id, archiveId: null, occurredAt: m.receivedAt, peer, subject: m.subject,
    fingerprint: createHash("sha256").update(JSON.stringify([m.messageId, m.fromAddress, peer, m.subject, +m.receivedAt])).digest("hex"),
  }));
  assert.deepEqual(await directBriefingEvents(owner.id, [...events, {...events[0],archiveId:second.id}], {gte:new Date(since),lt:now}), [events[1]]);
  // Seed a second page of reviewed notifications in the disposable fixture.
  const paging = Array.from({length:21},(_,i) => ({
    ...mail(9400+i, "notices@made-in-china.com", pub, "Fixture buyer asks for seats", "Fixture platform lot " + i),
    receivedAt: new Date(date + "T01:00:" + String(i).padStart(2,"0") + "+08:00"),
  }));
  await deposit(pub,paging);
  const mids = new Set(paging.map(m => m.messageId)), sql = await openReviewDatabase();
  try {
    const notices = (await platformCandidates(sql,String(owner.id),since)).filter(n => mids.has(n.mid));
    assert.equal(notices.length,paging.length);
    for (const n of notices) await insertAiDecision(sql, {
      userId:String(owner.id),accountId:n.box,src:n.src,sourceId:n.id,mkey:n.mkey,peer:n.peer,seal:n.seal,occurredAt:n.at,
      verdict:"inquiry",confidence:1,reason:"fixture",title:n.subject,need:"fixture seats",nextStep:null,company:null,
      country:null,product:null,quantity:null,model:"fixture",inputTokens:0,outputTokens:0,
    },PLATFORM_PROMPT_VERSION);
  } finally {await sql.end();}
  passed("platform: separate direct, Alibaba and Made-in-China intake, uncertain work, archived and inbox evidence");
  return { date, title: kept.title, href: kept.href, review: kept.review };
}
