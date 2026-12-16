import { salesInquiryCopiesFixture } from "./sales-inquiry-copies-fixture.mjs";
import { join } from "node:path";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { inquiryReviewFile, leadReviewSeal, mailReviewSeal, readInquiryReviews as readInquiryReviewsFor, recordMailReview } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";
import { activityOriginals } from "../../../src/lib/customers/timeline.ts";
import { buildBriefing, readBriefingHistory, saveBriefing } from "../../../src/lib/customer-mail/briefing.ts";
import { morningWindow } from "../../../src/lib/customer-mail/morning-report.ts";
import { operationsStore, localFolder } from "../../../src/lib/customer-mail/store.ts";
import assert from "node:assert/strict";
import { dailyWindow, readMorningInquiries, readDailyInquiries } from "../../../src/lib/customer-mail/daily.ts";
import { getTeamUserContext } from "../../../src/lib/team-permissions.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { readAiDecisions } from "../../../src/lib/customer-mail/inquiry-ai-store.ts";
import { decisionsForView } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";
import { platformInquiriesFixture } from "./platform-inquiries-fixture.mjs";
import { forwardedFormFixture } from "./forwarded-form-fixture.mjs";
import { readFollowupWork } from "../../../src/lib/customer-mail/followup-work.ts";

export async function dailyInquiriesFixture({ db, owner, sales, pub, rep, mail, archive, deposit, passed }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  const date = "2023-06-14";
  const pageDay = "2023-06-12";
  const buyer = "purchasing@daily-machinery.invalid";
  const visitor = "office@daily-assembly.invalid";
  const company = "Meadowbrook Assembly";
  const companyName = (i) => "Daily Works " + String(i + 1).padStart(2, "0");
  const iso = (time) => new Date(time + "+08:00");
  const instant = iso(date + "T15:00:00");
  assert.equal(dailyWindow("2023-02-29", instant).selected, date);
  assert.equal(dailyWindow("2099-12-31", instant).selected, date);
  assert.equal(dailyWindow(undefined, iso("2023-06-15T00:00:00")).selected, "2023-06-15");

  const newYear = iso("2025-01-01T00:00:00");
  assert.deepEqual(dailyWindow(undefined,newYear,"2025").days,["2025-01-01"]);
  const leap = dailyWindow(undefined,newYear,"2024").days;
  assert.equal(leap.length,366);
  assert.deepEqual(leap.slice(58,61),["2024-02-28","2024-02-29","2024-03-01"]);
  const recent = dailyWindow(undefined,newYear);
  assert.equal(recent.days.length,365);
  assert.equal(recent.days[0],"2024-01-03");
  assert.equal(dailyWindow(undefined,newYear,"2099").year,null);
  assert.equal(dailyWindow("2024-01-03",newYear).year,null);
  assert.equal(dailyWindow("2024-01-02",newYear).year,"2024");

  const row = (uid, time, from, box, body, title) => ({
    ...mail(uid, from, box, body, title),
    receivedAt: iso(time),
    fromName: "Purchasing Team",
  });
  const request = "Please quote an assembly line for our plant.";
  const direct = row(701, date + "T00:00:00", buyer, pub, request, "Plant assembly line RFQ");
  await deposit(pub, [
    direct,
    row(
      702,
      date + "T15:25:00",
      buyer,
      pub,
      "Please quote welding fixtures for our new truck plant.",
      "Fwd: Truck welding RFQ",
    ),
  ]);
  await archive(pub, direct);
  await archive(
    pub,
    row(
      703,
      "2023-06-13T23:59:59",
      "previous@daily-stamping.invalid",
      pub,
      request,
      "Press assembly line request",
    ),
  );
  await archive(
    rep,
    row(704, date + "T08:00:00", "rep-only@daily-casting.invalid", rep, request, "Assembly RFQ for casting"),
  );
  await archive(
    pub,
    row(
      705,
      date + "T11:00:00",
      pub.email,
      pub,
      "Please follow up with this customer.\n-----Original Message-----\nFrom: Buyer <handoff@daily-lifting.invalid>\nSubject: Gantry project\n\nPlease quote welding fixtures for our plant.",
      "Fwd: Gantry project for daily fixture",
    ),
    "sent",
    rep.email,
  );
  await archive(
    pub,
    row(707, date + "T11:16:00", pub.email, pub,
      "We will review your RFQ.\n-----Original Message-----\nFrom: Buyer <quoted@daily-lifting.invalid>\nSubject: Fixture project\n\nPlease quote welding fixtures for our plant.",
      "Re: Fwd: Fixture project for daily fixture"),
    "sent",
    "quoted@daily-lifting.invalid",
  );
  await archive(
    pub,
    row(
      706,
      date + "T13:00:00",
      "events@daily-chamber.invalid",
      pub,
      "Membership renewal and newsletter.",
      "Annual general assembly",
    ),
  );

  const reviewedPeer = "engineering@daily-custom.invalid";
  await archive(pub, row(725, date + "T14:00:00", reviewedPeer, pub,
    "Heavy vehicle chassis assembly layout, revision 6.", "Layout specifications"));

  const siteKey = "primary.example.invalid";
  const uuid = (n) => "36990c60-1473-46bf-a13e-" + String(n).padStart(12, "0");
  const website = async (n, time, name, address, rejected = false) => {
    const lead = await db.lead.create({
      data: {
        userId: owner.id,
        sourceType: "website",
        leadNo: "daily-form-" + n,
        companyName: name,
        email: address,
        title: "Daily welding inquiry " + n,
        remark: "询价内容：" + request,
        createdAt: iso(time),
      },
    });
    const source = await db.websiteLeadSource.create({
      data: {
        ownerId: owner.id,
        siteKey,
        externalLeadId: uuid(n),
        source: "contact",
        utm: { source: "fixture-search" },
        leadId: lead.id,
        qualificationVersion: rejected ? 1 : 0,
      },
    });
    if (rejected)
      await db.websiteLeadQualification.create({
        data: {
          sourceId: source.id,
          version: 1,
          operationKey: "fixture-exclude",
          payloadHash: "a".repeat(64),
          outcome: "disqualified",
          reason: "Fixture rejected",
          reviewerId: owner.id,
          attributionStatus: "unverified",
        },
      });
    return String(lead.id);
  };
  const notice = async (uid, n, time, address, name) => {
    const fields = {
      "Lead ID": uuid(n),
      Name: "Plant Buyer",
      Email: address,
      Company: name,
      Page: "https://" + siteKey + "/contact",
      Message: request,
    };
    const html =
      "<h1>New inquiry</h1><table>" +
      Object.entries(fields)
        .map(([k, v]) => "<tr><th>" + k + "</th><td>" + v + "</td></tr>")
        .join("") +
      "</table>";
    await archive(pub, {
      ...row(uid, time, "inquiry@send.primary.example.invalid", pub, "", "New EXAMPLE inquiry from Plant Buyer"),
      htmlContent: html,
    });
  };
  const siteId = await website(1, date + "T09:00:00", company, visitor);
  await notice(710, 1, date + "T09:05:00", visitor, company);
  await notice(711, 1, date + "T09:06:00", visitor, company);
  await website(2, "2023-06-01T09:00:00", "Old Daily Assembly", visitor);
  await notice(712, 2, date + "T10:05:00", visitor, "Old Daily Assembly");
  await website(3, date + "T09:15:00", "Rejected Daily Assembly", visitor, true);
  await notice(713, 3, date + "T09:16:00", visitor, "Rejected Daily Assembly");
  await notice(714, 4, "2023-06-01T08:00:00", visitor, "Old Unlinked Assembly");
  await notice(715, 4, date + "T08:00:00", visitor, "Old Unlinked Assembly");
  await notice(716, 5, date + "T14:00:00", visitor, "Riverside Assembly");
  await notice(717, 5, date + "T14:01:00", visitor, "Riverside Assembly");
  // Delayed CRM registration of a form whose notification arrived the previous week.
  await notice(718, 6, "2023-06-01T07:00:00", visitor, "Late Recorded Assembly");
  await website(6, date + "T10:20:00", "Late Recorded Assembly", visitor);
  // The first accessible form is in the previous year; counting the CRM retry would shift both totals.
  await notice(719,7,"2022-12-31T23:59:00",visitor,"Year End Assembly");
  await website(7,"2023-01-01T00:01:00","Year End Assembly",visitor);
  await website(8,"2024-02-29T13:00:00","Leap Day Assembly",visitor);

  const metadataDay = "2024-01-18";
  const form = "Name: Fixture Buyer\nEmail: " + visitor + "\nMessage: " + request;
  const relayHeader = "Lead: " + uuid(60) + "\nSite: https://www.factory.example.invalid\nPage: /contact\n";
  const footer = "\n---\n\nDate: 01/18/2024\nTime: 10:00\nPage URL: https://global.example.invalid/contact/" +
    "\nUser Agent: Fixture Browser\nRemote IP: 192.0.2.1\nPowered by: Elementor";
  for (const [uid, sender, subject, textContent] of [
    [730,"inquiry@send.primary.example.invalid","New EXAMPLE website inquiry",relayHeader + form],
    [731,pub.email,"New message from Fixture",form + footer],
    [732,"inquiry@send.primary.example.invalid","New EXAMPLE website inquiry",form + "\n" + relayHeader],
  ]) {
    await archive(pub, {...row(uid, metadataDay + "T10:00:00", visitor, pub, "", subject),
      fromAddress:sender, textContent});
  }
  const annualChecks = new Map([["2023-06-01",3],[pageDay,21],["2023-06-13",1],[date,4]]);
  const registrations = [];
  for (let month=1;month<=12;month++) {
    if (month===6) continue;
    for (const [week,base] of [2,6,16,22].entries()) {
      const day = "2023-" + String(month).padStart(2,"0") + "-" + String(base + month%3).padStart(2,"0");
      const count = (month+week)%5 + 1;
      annualChecks.set(day,count);
      for (let i=0;i<count;i++) registrations.push({userId:owner.id,sourceType:"website",
        leadNo:"calendar-"+day+"-"+i,title:"Fixture press inquiry",companyName:"Calendar Assembly",
        createdAt:iso(day+"T09:00:00")});
    }
  }
  await db.lead.createMany({data:registrations});
  const pagedNames = Array.from({ length: 21 }, (_, i) => companyName(i));
  await db.lead.createMany({
    data: pagedNames.map((name, i) => ({
      userId: owner.id,
      sourceType: "website",
      leadNo: "daily-pagination-" + i,
      title: "Press line",
      companyName: name,
      createdAt: new Date(+iso(pageDay + "T12:00:00") - i * 60000),
    })),
  });
  await syncOperations("increment", { pages: 500, work: 10000 });
  const manager = await getTeamUserContext({ userId: String(owner.id) });
  const individual = await getTeamUserContext({ userId: String(sales.id) });
  const result = await readDailyInquiries(manager, date);
  assert.equal(morningWindow(iso(date+"T08:59:59")),null);
  const scheduled = morningWindow(iso(date+"T09:00:00"));
  assert.equal(+scheduled.end-+scheduled.start,86400000);
  assert.equal(+morningWindow(instant).end,+scheduled.end);
  const prior = await readDailyInquiries(manager,"2023-06-13",undefined,instant);
  const expected = [...prior.rows,...prior.forwards,...result.rows,...result.forwards]
    .filter(i=>i.at>=scheduled.start.toISOString() && i.at<scheduled.end.toISOString());
  const inputs = await readMorningInquiries(manager,scheduled.start,scheduled.end);
  assert.deepEqual(inputs.items.map(i=>i.key).sort(),expected.map(i=>i.key).sort());
  const brief = await buildBriefing(manager, {...result,checkedAt: instant.toISOString()});
  const noteFolder = join(localFolder(),"daily-briefings",brief.scope,date);
  await mkdir(noteFolder,{recursive:true,mode:0o700});
  const windowLabel="2023-06-13 09:00 至 2023-06-14 09:00（北京）";
  await writeFile(join(noteFolder,"editorial.json"),JSON.stringify({
    inquiryChannel:"direct",source:"测试早报",window:windowLabel,generatedAt:new Date(+scheduled.end+60000).toISOString(),
    points:[
      {title:"访厂安排",action:"核对接待人和访厂时间。"},
      {title:"装配线方案",action:"确认客户要求的产能，再提交方案。"},
      {title:"招标截止",action:"核对官方平台的报名时间。"},
    ],
  }),{mode:0o600});
  await writeFile(join(noteFolder,"ai-morning.json"),JSON.stringify({inquiryChannel:"direct",source:"OpenAI 自动早报（夹具）",window:windowLabel,generatedAt:scheduled.end.toISOString(),
    points:[{title:"测试收信覆盖",action:"核对邮箱状态。",references:[{href:"/dashboard/mail/settings",label:"邮箱状态"}]}]}),{mode:0o600});
  await Promise.all([saveBriefing(brief),saveBriefing(brief)]);
  await saveBriefing({...brief,summary:"Same-hour retry"});
  const logged = await readBriefingHistory(brief);
  assert.equal(logged.length,1);
  assert.equal(logged[0].summary,brief.summary);
  assert.equal((await readBriefingHistory(await buildBriefing(individual,await readDailyInquiries(individual,date)))).length,0);
  assert.equal(result.mailState, "ready");
  assert.deepEqual([result.total, result.webCount, result.mailCount, result.forwards.length], [4, 2, 2, 1]);
  assert.equal(result.rows.filter((r) => r.peer === buyer).length, 2);
  const web = result.rows.find((r) => r.title === company);
  assert.equal(web.source, "网站表单 · " + siteKey);
  assert.equal(web.mailbox, pub.email);
  assert.equal(web.campaignSource, "fixture-search");
  assert.equal(result.channels.reduce((n,[,count])=>n+count,0),result.total);
  assert.equal(new Map(result.channels).get("客户直接来信 · " + pub.email),2);
  assert.equal(result.forwards[0].source,"邮件转发");
  assert.equal(web.href, "/dashboard/leads?websiteLeadId=" + siteId);
  assert(web.mailHref?.includes("/dashboard/mail/"));
  assert.equal(result.forwards[0].peer, "handoff@daily-lifting.invalid");
  assert.equal(result.days.find((d) => d.day === "2023-06-13").count, 1);
  const earlier = await readDailyInquiries(manager, "2023-06-01");
  assert.equal(earlier.total, 3);
  assert.equal(
    earlier.rows.find((r) => r.title === "Late Recorded Assembly").at,
    iso("2023-06-01T07:00:00").toISOString(),
  );
  assert.equal((await readDailyInquiries(manager, "2023-06-25")).total, 0);
  const salesDay = await readDailyInquiries(individual, date);
  assert.deepEqual(
    salesDay.rows.map((r) => r.peer),
    ["rep-only@daily-casting.invalid"],
  );
  assert.equal(salesDay.forwards.length, 0);
  const annual = await readDailyInquiries(manager, undefined, undefined, {year:"2023"});
  assert.equal(annual.year,"2023");
  assert.equal(annual.days.length,365);
  assert.deepEqual(annual.days.filter(d=>d.count).map(d=>[d.day,d.count]),[...annualChecks].sort());
  const lastDay = [...annualChecks.keys()].sort().at(-1);
  assert.equal(annual.date,lastDay);
  assert.equal(annual.rows.length,annualChecks.get(lastDay));
  assert.equal(salesDay.days.reduce((sum,d)=>sum+d.count,0),1);
  assert.equal(salesDay.years.includes("2022"),false);
  const old = await readDailyInquiries(manager,undefined,undefined,{year:"2022"});
  assert.equal(old.date,"2022-12-31");
  assert.equal(old.total,1);
  assert.equal(old.rows[0].title,"Year End Assembly");
  const leapDay = await readDailyInquiries(manager,undefined,undefined,{year:"2024"});
  assert.equal(leapDay.date,"2024-02-29");
  const metadataRows = await readDailyInquiries(manager, metadataDay);
  assert.deepEqual(metadataRows.rows.map(r=>r.source).sort(),
    ["网站表单 · factory.example.invalid","网站表单 · global.example.invalid","网站表单（站点待核实）"].sort());
  const secondPage = await readDailyInquiries(manager, pageDay, "2");
  assert.equal(secondPage.total, 21);
  assert.deepEqual(secondPage.channels,[["网站表单（站点待核实）",21]]);
  assert.equal(secondPage.rows[0].title, pagedNames.at(-1));
  const index = operationsStore(true);
  const original = index.prepare("SELECT id,mkey,data FROM evidence WHERE src='archive' AND peer=? AND json_extract(data,'$.author.author')=peer").get(reviewedPeer);
  index.close();
  assert.ok(original);
  const activity = {id:1n, userId:owner.id, relatedId:BigInt(original.id), relatedType:"mail_archive", mailKey:original.mkey};
  assert.equal((await activityOriginals(owner.id,[activity])).get(1n),"/dashboard/mail/archive?id="+original.id);
  assert.equal((await activityOriginals(sales.id,[activity])).size,0);
  const lead = await db.lead.findUniqueOrThrow({where:{id:BigInt(siteId)}});
  await writeFile(inquiryReviewFile(), JSON.stringify({
    version: 1, excludedLeads: [{seal:leadReviewSeal(lead), note:"Synthetic test entry"}],
    mail: [{owner:String(owner.id), mkey:original.mkey,
      seal:mailReviewSeal(original.mkey,reviewedPeer,JSON.parse(original.data).author.text),
      action:"include", note:"Reviewed chassis assembly layout"}],
  }), {mode:0o600,flag:"wx"});
  try {
    const revised = await readDailyInquiries(manager,date);
    assert.equal(revised.total,result.total);
    assert.ok(revised.rows.some(r => r.peer===reviewedPeer && r.need==="Reviewed chassis assembly layout"));
    assert.ok(!revised.rows.some(r => r.href===web.href || r.href===web.mailHref));
    assert.deepEqual((await readDailyInquiries(individual,date)).rows,salesDay.rows);
  } finally {
    await unlink(inquiryReviewFile());
  }
  // AI triage: a mail the rules missed becomes an inquiry through a stored AI verdict;
  // "uncertain" only reaches the operations queue; a manual review always wins.
  {
    const { triageNewInquiries, readUsage } = await import("../../../src/lib/customer-mail/inquiry-triage.ts");
    const { readInquiryQueue } = await import("../../../src/lib/customer-mail/inquiry-queue-view.ts");
    const since = iso(date + "T00:00:00").toISOString();
    const dry = await triageNewInquiries({ apply: false, since, now: instant });
    const mine = dry.owners.find((o) => o.owner === String(owner.id));
    assert.ok(mine.list.some((x) => x.src === "archive" && x.id === String(original.id)), "rule-missed mail is a candidate");
    assert.equal(dry.usage.requests, 0);
    const inputs = [];
    const answer = (input) => {
      const yes = /chassis assembly/i.test(input.text);
      const no = /membership|newsletter/i.test(input.text);
      return {
        verdict: yes ? "inquiry" : no ? "not_inquiry" : "uncertain",
        confidence: 1.7,
        reason: "fixture verdict",
        title: yes ? "Fixture｜chassis layout" : null,
        need: yes ? "Chassis assembly line layout" : null,
        next_step: yes ? "Request drawings" : null,
        company: null, country: null, product: null, quantity: null,
      };
    };
    const stub = async (input) => {
      inputs.push(input);
      return { data: answer(input), usage: { input: 100, output: 20 }, model: "fixture-model" };
    };
    const day = (await triageNewInquiries({ apply: false, since, now: instant })).usage.day;
    const failed = await triageNewInquiries({ apply: true, since, now: instant, limit: 30, classify: async () => { throw Object.assign(new Error("private fixture transport detail"), { code: "ETIMEDOUT" }); } });
    assert.equal(failed.usage.failed, 1);
    assert.deepEqual(failed.usage.reasons, [{ category: "连接超时", count: 1 }]);
    assert.deepEqual((await readUsage(day)).failureCounts, { timeout: 1 });
    assert.equal((await readInquiryReviewsFor(owner.id)).ai.size, 0, "a failed call writes no verdict");
    const queued = await readInquiryQueue(owner.id, 1);
    assert.equal(queued.counts.retry, 1n);
    assert.ok(queued.counts.pending > 0n);
    assert.equal(queued.rows[0].failure, "timeout");
    assert.equal((await readInquiryQueue(sales.id, 1)).rows.length, 0);
    const retryAt = +instant + 300_000;
    assert.equal((await readUsage(day)).retryAfter, retryAt);
    const paused = await triageNewInquiries({ apply:true, since, now:new Date(retryAt - 1), limit:30, classify:stub });
    assert.equal(paused.usage.requests,1);
    assert.equal(inputs.length,0);
    const onHold = await readInquiryQueue(owner.id,1);
    assert.equal(onHold.rows[0].attempts,1);
    const applied = await triageNewInquiries({ apply: true, since, now: new Date(retryAt), limit: 30, classify: stub });
    assert.equal((await readUsage(day)).retryAfter,undefined);
    assert.equal(applied.usage.ok, inputs.length);
    assert.ok(inputs.length >= 2);
    const sent = JSON.stringify(inputs);
    assert.ok(!sent.includes(reviewedPeer) && !/[\w.+-]+@[\w-]+\.invalid/.test(sent), "addresses are masked before the model");
    const reviews = await readInquiryReviewsFor(owner.id);
    const allDecisions = await readAiDecisions(owner.id);
    assert.equal((await readInquiryQueue(owner.id, 1)).counts.retry, 0n);
    for (const view of ["inquiries", "followups"]) {
      for (const action of ["include", "exclude"]) {
        // Rotate the manual decision across positive, negative and uncertain originals.
        for (const row of allDecisions) {
          const manual = new Map([[row.seal, { action }]]);
          const filtered = await readAiDecisions(owner.id, undefined, {
            includeUncertain: view === "followups", included: action === "include" ? [row.seal] : [],
          });
          assert.deepEqual(decisionsForView(manual, filtered, view), decisionsForView(manual, allDecisions, view));
        }
      }
    }
    const chassis = [...reviews.ai.values()].find((d) => d.verdict === "inquiry");
    assert.equal(chassis.peer, reviewedPeer);
    assert.equal(chassis.confidence, 1);
    assert.ok(reviews.uncertain.length >= 1);
    const withAi = await readDailyInquiries(manager, date);
    const aiRow = withAi.rows.find((r) => r.peer === reviewedPeer);
    assert.equal(aiRow?.decidedBy, "ai");
    assert.equal(aiRow.need, "Chassis assembly line layout");
    assert.equal(aiRow.nextStep, "Request drawings");
    assert.equal(withAi.total, result.total + 1, "only the AI inquiry is counted; uncertain is not");
    const rule = withAi.rows.find((r) => r.peer === buyer);
    if (rule) assert.equal(rule.decidedBy, "rule");
    const board = await readFollowupWork(manager, { queue: "decisions" }, instant);
    assert.ok(board.items.some((i) => i.id.startsWith("ai-uncertain/") && i.review), "uncertain verdicts wait in 运营待办");
    assert.ok(!board.items.some((i) => i.peer === reviewedPeer));
    const again = await triageNewInquiries({ apply: true, since, now: instant, limit: 30, classify: stub });
    assert.equal(again.usage.ok, inputs.length, "decided mail is never sent twice");
    assert.equal((await readUsage(day)).requests, inputs.length + 1);
    await recordMailReview({ owner: String(owner.id), mkey: chassis.mkey, seal: chassis.seal, action: "exclude", note: "Not an inquiry" });
    try {
      const overridden = await readDailyInquiries(manager, date);
      assert.ok(!overridden.rows.some((r) => r.peer === reviewedPeer), "manual exclude overrides AI");
      assert.equal(overridden.total, result.total);
      assert.ok(!(await readInquiryReviewsFor(owner.id)).ai.has(chassis.seal));
    } finally {
      await unlink(inquiryReviewFile());
      await db.$executeRawUnsafe("DELETE FROM inquiry_ai_decisions");
    }
    assert.equal((await readDailyInquiries(manager, date)).total, result.total);
    const late = row(9123, "2001-03-12T23:58:00", reviewedPeer, pub,
      "Heavy vehicle chassis assembly layout, revision 8.", "Late imported specifications");
    const lateArchive = await archive(pub, late);
    const stalled = row(9124, "2001-03-13T00:01:00", reviewedPeer, pub,
      "Please see the revision of the chassis assembly line layout.", "Stalled fixture analysis");
    const stalledArchive = await archive(pub, stalled);
    await syncOperations("increment", { pages: 500, work: 10000 });
    const tomorrow = iso("2023-06-16T00:04:00");
    const beforeMidnight = iso("2023-06-15T23:59:00");
    const preview = await triageNewInquiries({ apply: false, now: beforeMidnight });
    const target = preview.owners.flatMap(o => o.list).find(v => v.src === "archive" && v.id === String(lateArchive.id));
    const stalledTarget = preview.owners.flatMap(o => o.list).find(v => v.src === "archive" && v.id === String(stalledArchive.id));
    assert.ok(target, "a newly archived original older than the first routine day is eligible");
    assert.ok(stalledTarget);
    const attempt = { apply: true, onlyMkey: target.mkey, limit: 1 };
    const oldLimit = process.env.CRM_INQUIRY_AI_DAILY_LIMIT;
    process.env.CRM_INQUIRY_AI_DAILY_LIMIT = "1";
    try {
      const failed = await triageNewInquiries({ ...attempt, now: beforeMidnight, classify: async () => {
        throw Object.assign(new Error("fixture"),{name:"ModelHttpError",status:429});
      } });
      assert.equal(failed.usage.failed, 1);
      const capped = await triageNewInquiries({ ...attempt, now: beforeMidnight, classify: stub });
      assert.equal(capped.usage.requests, 1);
      assert.equal(capped.usage.ok, 0);
      const overnight = await triageNewInquiries({ ...attempt, now: iso("2023-06-16T00:01:00"), classify:stub });
      assert.equal(overnight.usage.requests,0);
      assert.equal(overnight.usage.failed,0);
      const recovered = await triageNewInquiries({ ...attempt, now: tomorrow, classify: stub });
      assert.equal(recovered.usage.ok, 1);
      assert.equal(recovered.owners.flatMap(o => o.decisions)[0].at, late.receivedAt.toISOString());
      const replay = await triageNewInquiries({ ...attempt, now: tomorrow, classify: stub });
      assert.equal(replay.owners.flatMap(o => o.list).length, 0);
    } finally {
      if (oldLimit === undefined) delete process.env.CRM_INQUIRY_AI_DAILY_LIMIT;
      else process.env.CRM_INQUIRY_AI_DAILY_LIMIT = oldLimit;
      await db.inquiryAiDecision.deleteMany({ where: { userId: owner.id, mkey: target.mkey } });
      await db.mailFolderMessage.delete({ where: { id: lateArchive.id } });
    }
    let requests = 0;
    const retry = { ...attempt, onlyMkey: stalledTarget.mkey, classify: async () => {
      requests++;
      throw Object.assign(new Error("private fixture transport detail"), { code: "ENETUNREACH" });
    } };
    try {
      for (const day of ["2023-06-17", "2023-06-18", "2023-06-19"]) {
        const now = iso(day + "T08:00:00");
        for (const minutes of [0, 5, 15, 35]) await triageNewInquiries({ ...retry, now: new Date(+now + minutes * 60_000) });
        assert.equal(requests, day === "2023-06-17" ? 3 : 6);
      }
      const stopped = await readInquiryQueue(owner.id, 1);
      assert.equal(stopped.counts.stopped, 1n);
      assert.equal(stopped.rows[0].sourceId, stalledArchive.id);
      assert.equal(stopped.rows[0].attempts, 6);
      assert.equal(stopped.rows[0].failure, "network");
      const { morningTriage } = await import("../../../src/lib/customer-mail/morning-operations.ts");
      const morning = await morningTriage(manager,beforeMidnight,tomorrow);
      const queuePoint = morning.find(item => item.title === "邮件分析队列仍有未决记录");
      assert.ok(queuePoint?.action.includes("已停止重试 1 封"));
      assert.equal(queuePoint.references[0].href,"/dashboard/operations/mail-analysis");
      assert.ok(!JSON.stringify(queuePoint).includes("private fixture"));
      assert.deepEqual(await morningTriage(individual,beforeMidnight,tomorrow),[]);
      const saved = await db.inquiryAiQueue.findFirstOrThrow({ where: { userId: owner.id, sourceId: stalledArchive.id } });
      await recordMailReview({ owner: String(owner.id), mkey: saved.mkey, seal: saved.seal, action: "exclude", note: "Fixture reviewed" });
      try {
        assert.equal((await readInquiryQueue(owner.id, 1)).counts.stopped, 0n);
        const afterReview = await morningTriage(manager,beforeMidnight,tomorrow);
        assert.ok(!afterReview.some(item => item.action.includes("已停止重试 1 封")));
      } finally {
        await unlink(inquiryReviewFile());
      }
    } finally {
      await db.mailFolderMessage.delete({ where: { id: stalledArchive.id } });
      await syncOperations("rebuild", { pages: 500, work: 10000 });
    }
    assert.equal((await readInquiryQueue(owner.id, 1)).counts.stopped, 0n, "queue requires a readable current original");
    passed("analysis queue retains failures across days, caps attempts and hides decided or missing originals");
    passed("transport pause stops the batch across Beijing midnight, consumes no paused attempts and keeps stopped work in the manager report until reviewed");
    passed("delayed import predating activation survives daily budget exhaustion, midnight and replay");
    passed("AI triage: candidates, masking, failure without verdict, AI inquiry counted, uncertain only in 运营待办, no repeat calls, manual override");
  }
  // Simulate a reviewed WhatsApp request that preceded a known website inquiry.
  const { importWhatsApp } = await import("../../import-reviewed-whatsapp.mjs");
  const first = iso("2023-06-11T18:00:00").toISOString();
  const fixture = {key:"WA-"+"a".repeat(28),title:"Fixture WhatsApp inquiry",contact:"Fixture Contact",company:"",
    country:"",phones:[],email:"",customer:null,first,last:first,
    review:{mailStatus:"已核到网站或平台通知",need:"Fixture press",next:"Confirm quantity",note:"Fixture evidence",historical:false,
      proofs:[],firstOther:null,messageIds:[],originals:["Fixture conversation"],matches:[{key:web.key,at:web.at}]}};
  const [customerId] = await importWhatsApp(owner.id,[fixture],true);
  try {
    assert.deepEqual(await importWhatsApp(owner.id,[fixture],true),[customerId]);
    const revised = await readDailyInquiries(manager,"2023-06-11");
    assert.equal(revised.whatsappCount,1);
    assert.equal(revised.rows.find(i=>i.kind==="WhatsApp").href,"/dashboard/customers/"+customerId);
    assert.equal((await readDailyInquiries(manager,date)).total,result.total-1);
    assert.equal((await readDailyInquiries(individual,"2023-06-11")).whatsappCount,0);
    const query = {queue:"all",q:fixture.title};
    const board = await readFollowupWork(manager,query);
    assert.equal(board.items.length,1);
    assert.equal(board.items[0].receivedVia,"WhatsApp");
    assert.equal(board.items[0].status,"WhatsApp 询盘，转交待核实");
    assert.equal(board.counts.missing,0);
    assert.equal(board.counts.review,1);
    assert.equal(board.items[0].href,"/dashboard/customers/"+customerId);
    assert.match(board.items[0].whatsappHref,/#whatsapp-\d+$/);
    assert.equal((await readFollowupWork(individual,query)).items.length,0);
  } finally {
    await db.customerActivity.deleteMany({where:{customerId:BigInt(customerId)}});
    await db.customerContact.deleteMany({where:{customerId:BigInt(customerId)}});
    await db.lead.deleteMany({where:{leadNo:fixture.key}});
    await db.customer.delete({where:{id:BigInt(customerId)}});
  }
  passed(
    "daily inquiries: Beijing midnight, preserved distinct requests, merged originals and form retries across days, excluded reviews and transfers, mailbox/website visibility and stable pagination",
  );
  await salesInquiryCopiesFixture({ db, owner, sales, rep, mail, archive, deposit, passed });
  const platform = await platformInquiriesFixture({ owner, pub, manager, individual, mail, archive, deposit, passed, db });
  const forwardedForm = await forwardedFormFixture({ owner, manager, individual, pub, rep, mail, archive, deposit, passed, db });
  const headerOnly = row(9511, "2019-12-31T23:59:30", buyer, pub, request, "Historical assembly line RFQ");
  const firstReceipt = iso("2020-01-01T00:00:15");
  const laterReceipt = iso("2020-01-02T09:00:00");
  const source = await archive(pub, headerOnly);
  const mirror = await archive(pub, { ...headerOnly, uid: 9512 });
  const independent = row(9513, "2020-01-01T10:00:00", buyer, pub,
    "Please quote a robot welding cell for the separate new plant.", "New robot cell RFQ");
  await archive(pub, independent);
  await syncOperations("increment", { pages: 500, work: 10000 });
  const historicalDay = day => readDailyInquiries(manager, day, undefined, { year: day.slice(0, 4) });
  assert.equal((await historicalDay("2019-12-31")).total, 1);
  assert.equal((await historicalDay("2020-01-01")).total, 1);
  await db.mailFolderMessage.update({ where: { id: mirror.id }, data: { mailboxAt: laterReceipt } });
  await syncOperations("increment", { pages: 500, work: 10000 });
  assert.equal((await historicalDay("2019-12-31")).total, 0);
  assert.equal((await historicalDay("2020-01-02")).total, 1);
  await db.mailFolderMessage.update({ where: { id: source.id }, data: { mailboxAt: firstReceipt } });
  await syncOperations("increment", { pages: 500, work: 10000 });
  const corrected = await historicalDay("2020-01-01");
  assert.deepEqual(corrected.rows.map(item => item.originalMessageId).sort(), [headerOnly.messageId, independent.messageId].sort());
  assert.equal(corrected.days.find(day => day.day === "2020-01-01").count, 2);
  assert.equal(corrected.total, 2);
  assert.equal(corrected.channels.reduce((sum, [, count]) => sum + count, 0), 2);
  assert.equal(corrected.rows.find(item => item.originalMessageId === headerOnly.messageId).at, firstReceipt.toISOString());
  assert.equal((await historicalDay("2020-01-02")).total, 0);
  assert.equal((await historicalDay("2019-12-31")).total, 0);
  assert.equal((await db.mailFolderMessage.findUniqueOrThrow({ where: { id: source.id } })).occurredAt.toISOString(), headerOnly.receivedAt.toISOString());
  const priorMorning = await readMorningInquiries(manager, iso("2019-12-31T00:00:00"), iso("2020-01-01T00:00:00"));
  assert.ok(priorMorning.items.some(item => item.originalMessageId === headerOnly.messageId));
  assert.ok(corrected.rows.every(item => item.kind !== "转发线索"));
  assert.equal((await readDailyInquiries(individual, "2020-01-01", undefined, { year: "2020" })).total, 0);
  passed("calendar uses indexed receipt evidence across New Year, reassigns verified copies after backfill, preserves independent requests and keeps the original report and access scope");
  return { platform, forwardedForm, whatsapp:fixture, date, pageDay, pagedNames, siteId, company, lastDay, calendarCount:[...annualChecks.values()].reduce((a,b)=>a+b,0) };
}
