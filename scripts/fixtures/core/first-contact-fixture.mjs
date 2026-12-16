import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";

export async function firstContactFixture({
  db,
  owner,
  sales,
  former,
  login,
  api,
  origin,
  passed,
}) {
  assert.match(
    new URL(process.env.DATABASE_URL).pathname,
    /^\/crm_session_mail_[a-f0-9]+$/,
  );
  const createUser = (username, email, teamRole, status = 1) =>
    db.user.create({
      data: {
        username,
        email,
        passwordHash: owner.passwordHash,
        teamRole,
        status,
      },
    });
  const outsider = await createUser(
    "contact-other-manager",
    "contact-manager@example.invalid",
    "owner",
  );
  const colleague = await createUser(
    "contact-sales",
    "associate@staff-fixture.invalid",
    "sales",
  );
  const inactive = await createUser(
    "contact-inactive",
    "inactive@example.invalid",
    "sales",
    0,
  );
  const [managerCookie, salesCookie, outsiderCookie, colleagueCookie] =
    await Promise.all([owner, sales, outsider, colleague].map(login));
  const createBox = (email, archiveGeneration = 0) =>
    db.mailAccount.create({
      data: {
        userId: owner.id,
        email,
        password: "fixture",
        imapHost: "192.0.2.5",
        archiveGeneration,
      },
    });
  const box = await createBox("contact-scope@example.invalid");
  const staleBox = await createBox("contact-old-scope@example.invalid", 2);
  let sequence = 0;
  async function task(key, source = box, options = {}) {
    const peer = options.peer ?? key + "@buyer-fixture.invalid";
    const occurredAt = options.at ?? new Date("2026-01-01T02:00:00Z");
    const original = await db.mailFolderMessage.create({
      data: {
        userId: owner.id,
        accountId: source.id,
        version: 0,
        folderKey: "1".repeat(64),
        folder: "INBOX",
        kind: "inbox",
        validity: BigInt(1),
        uid: ++sequence,
        messageId: options.messageId ?? "<" + key + "@fixture.invalid>",
        sender: options.sender ?? peer,
        recipients: {},
        occurredAt,
        mailboxAt: options.deliveredAt,
        subject: "Private original subject sentinel",
        text: "Private body sentinel",
        html: "",
      },
    });
    const event = await db.inquiryMailEvent.create({
      data: {
        userId: owner.id,
        accountId: source.id,
        generation: 0,
        fingerprint: createHash("sha256").update(key).digest("hex"),
        peer,
        archiveId: original.id,
        type: key === "promotion" ? "promotion" : "inquiry",
        reason: "Synthetic contact fixture",
        subject: original.subject,
        occurredAt,
      },
    });
    return db.firstContactTask.create({
      data: {
        sourceUserId: owner.id,
        anchorId: event.id,
        groupKey: "contact-" + key,
        peer,
        lane: "FormerSales",
        basis: "业务员收件邮箱",
      },
    });
  }
  const race = await task("race");
  const stale = await task("stale-generation", staleBox);
  const promo = await task("promotion");
  const path = "/dashboard/followups/first-contact";
  const endpoint = "/api/followups/first-contact";
  const assign = (task, id = sales.id) => ({
    id: String(task.id),
    action: "assign",
    salesId: String(id),
    brief: "请核实客户对生产线的需求。",
  });
  const complete = (task, note = "已通过电话确认需求，随后发送报价。") => ({
    id: String(task.id),
    action: "complete", note, method: "电话", contactedAt: "2026-01-02T02:00:00Z",
    nextAt: "2026-01-03T02:00:00Z", nextStep: "核对技术图纸",
  });
  const post = (cookie, body) => api(endpoint, cookie, "POST", body);
  assert.equal((await post("", assign(race))).status, 401);
  assert.equal((await post(managerCookie, assign(stale))).status, 404);
  assert.equal((await post(managerCookie, assign(promo))).status, 404);
  assert.equal((await post(outsiderCookie, assign(race))).status, 404);
  assert.equal((await post(salesCookie, assign(race))).status, 403);
  for (const blocked of [former.id, owner.id, inactive.id])
    assert.equal(
      (await post(managerCookie, assign(race, blocked))).status,
      400,
    );
  const ownPage = await (await api(path, managerCookie)).text();
  const otherPage = await (await api(path, outsiderCookie)).text();
  assert(
    ownPage.includes(race.peer) &&
      !ownPage.includes(stale.peer) &&
      !otherPage.includes(race.peer),
  );
  assert.equal(
    (
      await fetch(origin + endpoint, {
        method: "POST",
        headers: {
          cookie: managerCookie,
          "content-type": "application/json",
          origin: "https://unrelated.invalid",
        },
        body: JSON.stringify(assign(race)),
      })
    ).status,
    403,
  );
  const concurrent = await Promise.all([
    post(managerCookie, assign(race)),
    post(managerCookie, assign(race, colleague.id)),
  ]);
  assert.deepEqual(
    concurrent.map((result) => result.status).sort(),
    [200, 409],
  );
  const mine = concurrent[0].status === 200;
  const winner = mine ? salesCookie : colleagueCookie;
  const loser = mine ? colleagueCookie : salesCookie;
  const receiver = mine ? sales : colleague;
  const record = await db.customer.create({
    data: {
      customerName: "Matched first contact",
      email: race.peer,
      userId: receiver.id,
      ownerId: receiver.id,
    },
  });
  const winnerPage = await (await api(path, winner)).text();
  assert(winnerPage.includes("/dashboard/customers/" + record.id));
  assert(
    winnerPage.includes(race.peer) &&
      !winnerPage.includes("Private original subject sentinel") &&
      !winnerPage.includes("Private body sentinel"),
  );
  assert(
    !winnerPage.includes("/dashboard/mail/evidence?") &&
      !winnerPage.includes("/dashboard/mail/archive?id=") &&
      !(await (await api(path, loser)).text()).includes(race.peer),
  );
  assert.equal((await post(loser, complete(race))).status, 404);
  assert.equal((await post(winner, complete(race, "  "))).status, 400);
  const accept = task => ({ id: String(task.id), action: "accept" });
  assert.equal((await post(winner, complete(race))).status, 409);
  assert.equal((await post(loser, accept(race))).status, 404);
  assert.equal((await post(winner, accept(race))).status, 200);
  assert.equal((await post(winner, accept(race))).status, 409);
  const finished = await Promise.all([
    post(winner, complete(race)),
    post(winner, complete(race, "已邮件首联")),
  ]);
  assert.deepEqual(finished.map((r) => r.status).sort(), [200, 409]);
  const saved = await db.firstContactTask.findUniqueOrThrow({
    where: { id: race.id },
  });
  assert.equal(saved.assignedBy, owner.id);
  assert.equal(saved.doneBy, mine ? sales.id : colleague.id);
  assert(
    saved.doneAt >= saved.assignedAt && saved.assignedAt !== null && saved.note,
  );
  assert.equal(saved.basis, "业务员收件邮箱");
  assert.equal(saved.lane, "FormerSales");
  passed(
    "first-contact scope, current-generation anchors, eligible sales, concurrent assignment and completion receipts",
  );

  const { persistFetchedMessages } = await import(
    "../../../src/lib/imap/sync.ts"
  );
  const publicBox = await db.mailAccount.findFirstOrThrow({
    where: { userId: owner.id, email: "info@staff.example.invalid", deletedAt: null },
  });
  const historical = await db.mailAccount.findFirstOrThrow({
    where: { userId: owner.id, email: "former@staff.example.invalid", deletedAt: null },
  });
  const mirror = await createBox(colleague.email);
  const privateBox = await db.mailAccount.create({
    data: {
      userId: colleague.id,
      email: colleague.email,
      password: "fixture",
      imapHost: "192.0.2.5",
    },
  });
  async function deposit(binding, key, intake = true, cc = [], peer = key + "@buyer-fixture.invalid") {
    const messageId = "<" + key + "@fixture.invalid>";
    await persistFetchedMessages({
      userId: binding.userId,
      accountId: binding.id,
      mailboxVersion: binding.connectionVersion,
      incrementalIntake: intake,
      messages: [
        {
          uid: ++sequence,
          messageId,
          fromAddress: peer,
          fromName: "Buyer",
          receivedAt: new Date("2026-01-01T02:00:00Z"),
          toAddress: [{ address: binding.email, name: "Team" }],
          ccAddress: cc,
          subject: "Plant assembly line RFQ",
          textContent: "Please quote a vehicle assembly line for our plant.",
          htmlContent: "",
        },
      ],
    });
    return db.firstContactTask.findMany({
      where: { sourceUserId: owner.id, peer },
    });
  }
  const [incoming] = await deposit(publicBox, "live-public");
  assert(
    incoming &&
      incoming.assigneeId === null &&
      incoming.sourceMessageId !== null,
  );
  assert.equal((await deposit(publicBox, "live-public")).length, 1);
  assert.equal((await deposit(mirror, "live-public")).length, 1);
  const alternateBuyer = "engineering@buyer-fixture.invalid";
  const customer = await db.customer.create({
    data: { userId: owner.id, customerName: "Confirmed supplement fixture", email: incoming.peer },
  });
  await db.customerContact.create({
    data: { userId: owner.id, customerId: customer.id, name: "Engineering", email: alternateBuyer },
  });
  const supplement = await db.mailFolderMessage.create({
    data: {
      userId: owner.id, accountId: publicBox.id, version: publicBox.archiveGeneration,
      folderKey: "1".repeat(64), folder: "INBOX", kind: "inbox", validity: 1n, uid: ++sequence,
      messageId: "<confirmed-supplement@fixture.invalid>", sender: alternateBuyer, recipients: {},
      occurredAt: new Date("2026-01-02T02:00:00Z"), subject: "Second drawing for the same RFQ", text: "Revised capacity", html: "",
    },
  });
  await db.inquiryMailEvent.create({
    data: { userId: owner.id, accountId: publicBox.id, generation: publicBox.archiveGeneration, peer: alternateBuyer,
      fingerprint: createHash("sha256").update("confirmed-supplement").digest("hex"), archiveId: supplement.id,
      subject: supplement.subject, occurredAt: supplement.occurredAt, type: "in", reason: "Supplement fixture" },
  });
  const supplementPath = `/dashboard/mail/archive?id=${supplement.id}`;
  const evidence = "同一工厂招标编号，工程联系人补充图纸";
  const link = { action: "link_supplement", id: String(incoming.id), archiveId: String(supplement.id), evidence };
  const review = await (await api(supplementPath, managerCookie)).text();
  assert.match(review, /归入已有采购/);
  assert.ok(review.includes(`value="${incoming.id}"`));
  assert.equal((await post(salesCookie, link)).status, 403);
  assert.equal((await post(outsiderCookie, link)).status, 404);
  assert.equal((await post(managerCookie, { ...link, id: String(race.id) })).status, 409);
  assert.equal((await post(managerCookie, link)).status, 200);
  assert.equal((await post(managerCookie, link)).status, 200);
  assert.equal((await db.firstContactMailSupplement.findUniqueOrThrow({ where: { archiveId: supplement.id } })).evidence, evidence);
  assert.match(await (await api(supplementPath, managerCookie)).text(), /已关联首联任务/);
  assert.equal((await api(supplementPath, salesCookie)).status, 404);
  assert.equal((await deposit(mirror, "confirmed-supplement", true, [], alternateBuyer)).length, 0);
  assert.equal((await deposit(mirror, "independent-purchase", true, [], incoming.peer)).length, 2);
  passed("confirmed supplement copies keep the first-contact task while independent same-buyer mail gets its own task");
  assert.equal((await deposit(privateBox, "private-only")).length, 0);
  assert.equal((await deposit(publicBox, "initial-backfill", false)).length, 0);
  assert.equal((await deposit(publicBox, "initial-backfill")).length, 0);
  assert.equal((await deposit(publicBox, "race")).length, 1); // Existing legacy archived origin.
  const [direct] = await deposit(mirror, "live-sales");
  assert.equal(direct.assigneeId, colleague.id);
  const [ambiguous] = await deposit(mirror, "many-recipients", true, [
    { address: "repone@staff.example.invalid", name: "SalesOne" },
  ]);
  assert.equal(ambiguous.assigneeId, null);
  const [held] = await deposit(historical, "live-former");
  assert.equal(held.assigneeId, null);
  const visible = await (
    await api(path + "?status=waiting", colleagueCookie)
  ).text();
  assert(visible.includes(direct.peer));
  passed(
    "incremental verified inquiry intake, physical source, historical import boundary, duplicate mirrors and FormerSales hold",
  );

  const calendarDate = "2024-04-18";
  const calendarAt = new Date(calendarDate + "T02:00:00Z");
  const calendarPeer = "calendar-rfq@buyer-fixture.invalid";
  const calendarMid = "<assigned-calendar@fixture.invalid>";
  const calendarTask = await task("calendar-original", box, {
    at: new Date("2024-04-17T15:59:59Z"), peer: calendarPeer, messageId: calendarMid,
  });
  const copy = await task("calendar-copy", mirror, {
    at: new Date("2024-04-19T02:00:00Z"), peer: calendarPeer, messageId: calendarMid,
  });
  const second = await task("calendar-second-project", box, {
    at: calendarAt, peer: calendarPeer,
  });
  const hidden = await task("calendar-hidden", box, { at: calendarAt });
  const invalid = await task("calendar-stale-source", staleBox, { at: calendarAt });
  const platformTask = await task("calendar-platform-source", box, {
    at: calendarAt, sender: "notice@alibaba.com",
  });
  const yearBoundary = await task("calendar-year-boundary", box, {
    at: new Date("2023-12-31T15:59:59Z"), deliveredAt: new Date("2023-12-31T16:00:01Z"),
  });
  for (const item of [calendarTask, copy, second, platformTask, yearBoundary])
    assert.equal((await post(managerCookie, assign(item, colleague.id))).status, 200);
  await db.firstContactTask.update({where: {id: invalid.id}, data: {assigneeId: colleague.id}});
  assert.equal((await post(managerCookie, assign(hidden))).status, 200);
  assert.equal((await post(colleagueCookie, accept(second))).status, 200);
  const futureContact = { ...complete(second), nextAt: new Date(Date.now() + 7 * 86400000).toISOString() };
  assert.equal((await post(colleagueCookie, futureContact)).status, 200);
  for (const cookie of [managerCookie, colleagueCookie]) {
    assert((await (await api(path + "?status=planned", cookie)).text()).includes(second.peer));
    assert(!(await (await api(path + "?status=due", cookie)).text()).includes(second.peer));
  }
  await persistFetchedMessages({
    userId: colleague.id,
    accountId: privateBox.id,
    mailboxVersion: privateBox.connectionVersion,
    messages: [{
      uid: ++sequence, messageId: calendarMid, fromAddress: calendarPeer, fromName: "Buyer",
      receivedAt: new Date("2024-04-19T02:00:00Z"), toAddress: [{address: colleague.email, name: "Sales"}], ccAddress: [],
      deliveryAt: new Date("2024-04-19T02:01:00Z"),
      subject: "Assembly line calendar fixture",
      textContent: "Please quote a vehicle assembly line for our plant.", htmlContent: "",
    }],
  });
  const { syncOperations } = await import("../../../src/lib/customer-mail/worker.ts");
  await syncOperations("increment", { pages: 500, work: 10000 });
  const { getTeamUserContext } = await import("../../../src/lib/team-permissions.ts");
  const { readDailyInquiries } = await import("../../../src/lib/customer-mail/daily.ts");
  const managerContext = await getTeamUserContext({ userId: String(owner.id) });
  const colleagueContext = await getTeamUserContext({ userId: String(colleague.id) });
  assert.ok(managerContext && colleagueContext);
  const operationsDay = await readDailyInquiries(managerContext, "2026-01-01", undefined, { year: "2026" });
  const publicInquiry = operationsDay.rows.filter(row => row.originalMessageId === "<live-public@fixture.invalid>");
  assert.equal(publicInquiry.length, 1);
  assert.equal(publicInquiry[0].stage, "待指派");
  assert.equal(publicInquiry[0].firstContactHref, path + "?task=" + incoming.id);
  assert.ok(publicInquiry[0].href.startsWith("/dashboard/mail/"));
  assert.equal(operationsDay.total, operationsDay.channels.reduce((total, [, count]) => total + count, 0));
  const linked = await db.salesMatter.create({ data: {
    legacyTaskId: incoming.id, assigneeId: colleague.id, title: "Public inquiry", summary: "Archived purchase",
    receivedAt: new Date("2026-01-01T02:00:00Z"), firstContactAt: new Date("2026-01-01T02:30:00Z"),
  } });
  const linkedDay = await readDailyInquiries(managerContext, "2026-01-01", undefined, { year: "2026" });
  assert.equal(linkedDay.total, operationsDay.total);
  assert.equal(linkedDay.rows.find(row => row.originalMessageId === "<live-public@fixture.invalid>")?.stage, "已登记首联");
  await db.salesMatter.delete({ where: { id: linked.id } });
  const daily = date => readDailyInquiries(colleagueContext, date, undefined, { year: date.slice(0, 4) });
  const counts = days => Object.fromEntries(days.filter(day => ["2024-04-17", calendarDate, "2024-04-19"].includes(day.day))
    .map(({ day, count }) => [day, count]));
  const before = await daily("2024-04-19");
  assert.deepEqual(counts(before.days), { "2024-04-17": 0, [calendarDate]: 1, "2024-04-19": 1 });
  const anchor = await db.inquiryMailEvent.findUniqueOrThrow({ where: { id: calendarTask.anchorId } });
  const deliveredAt = new Date("2024-04-17T16:00:01Z");
  await db.mailFolderMessage.update({ where: { id: anchor.archiveId }, data: { mailboxAt: deliveredAt } });
  const after = await daily(calendarDate);
  assert.deepEqual(counts(after.days), { "2024-04-17": 0, [calendarDate]: 2, "2024-04-19": 0 });
  assert.equal(after.total, 2);
  assert.equal(after.channelCounts.direct, 2);
  assert.equal(after.channels.reduce((total, [, count]) => total + count, 0), 2);
  assert.equal(after.rows.filter(row => row.peer === calendarPeer).length, 2);
  const moved = after.rows.find(row => row.originalMessageId === calendarMid);
  assert.ok(moved);
  assert.equal(moved.at, deliveredAt.toISOString());
  assert.equal(moved.href, before.rows[0].href);
  assert.equal(moved.firstContactHref, "/dashboard/followups/first-contact?task=" + calendarTask.id);
  assert.deepEqual(await db.inquiryMailEvent.findUniqueOrThrow({ where: { id: anchor.id } }), anchor);
  assert.ok((await daily("2024-01-01")).rows.some(row => row.peer === yearBoundary.peer));
  assert.ok(!(await daily("2023-12-31")).rows.some(row => row.peer === yearBoundary.peer));
  passed("historical assigned-mail receipt evidence moves one inquiry between Shanghai dates with the same exact links, channel totals and unchanged legacy event; year boundary uses delivery");
  const calendarPath = "/dashboard?view=inquiries&date=" + calendarDate;
  const assignedDay = await (await api(calendarPath, colleagueCookie)).text();
  assert(assignedDay.includes(calendarPeer));
  assert(!assignedDay.includes(hidden.peer) && !assignedDay.includes(invalid.peer) && !assignedDay.includes(platformTask.peer));
  assert(!assignedDay.includes("Private original subject sentinel") && !assignedDay.includes("Private body sentinel"));
  assert(!(await (await api(calendarPath, salesCookie)).text()).includes(calendarPeer));
  const inaccessibleTask = await (await api(path + "?task=" + calendarTask.id, salesCookie)).text();
  assert(inaccessibleTask.includes("这条首联任务目前不可查看") && !inaccessibleTask.includes(calendarPeer));
  const platformDay = await (await api(calendarPath + "&channel=platform", colleagueCookie)).text();
  assert(platformDay.includes(platformTask.peer) && !platformDay.includes(calendarPeer));

  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--disable-background-networking"],
  });
  async function signedIn(cookie, width) {
    const ctx = await browser.newContext({
      viewport: { width, height: 900 },
      serviceWorkers: "block",
    });
    const sep = cookie.indexOf("=");
    await ctx.addCookies([
      { name: cookie.slice(0, sep), value: cookie.slice(sep + 1), url: origin },
    ]);
    const page = await ctx.newPage();
    await page.goto(origin + "/dashboard/followups");
    await page
      .getByRole("link", { name: /首联任务/ })
      .first()
      .click();
    await page.waitForURL((url) => url.pathname === path);
    return { ctx, page };
  }
  async function fillContact(row, note, at = "2026-01-02T10:00", next = "2026-01-03T10:00") {
    await row.getByLabel("实际联系时间").fill(at);
    await row.getByLabel("联系方式").selectOption("电话");
    await row.getByLabel("联系记录").fill(note);
    await row.getByLabel("下一步", { exact: true }).fill("发送项目报价");
    await row.getByLabel("下次跟进时间").fill(next);
  }
  try {
    const calendarSession = await signedIn(colleagueCookie, 390);
    const calendarPage = calendarSession.page;
    await calendarPage.goto(origin + "/dashboard?view=workbench&year=2024");
    const calendar = calendarPage.getByRole("region", { name: "询盘日历", exact: true });
    await calendar.getByRole("link", { name: "2024-04-19，0 条询盘", exact: true }).waitFor();
    await calendar.getByRole("link", { name: calendarDate + "，2 条询盘", exact: true }).click();
    const cards = calendarPage.getByRole("region", { name: "询盘明细" }).getByRole("article");
    await cards.first().waitFor();
    assert.equal(await cards.count(), 2);
    const ownedOriginal = cards.filter({has: calendarPage.getByRole("link", {name: "查看邮件原件"})});
    await ownedOriginal.getByRole("link", {name: "查看邮件原件"}).waitFor();
    await cards.filter({hasText: "已登记首联"}).getByRole("link", {name: "查看首联任务"}).waitFor();
    await ownedOriginal.getByRole("link", {name: "查看首联任务"}).click();
    const detail = calendarPage.getByRole("article", { name: "首联任务 " + calendarTask.id, exact: true });
    await detail.getByRole("button", { name: "确认接手询盘" }).click();
    await fillContact(detail, "已电话核实装配线需求");
    const completion = calendarPage.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST");
    await detail.getByRole("button", {name: "确认已首联"}).click();
    assert.equal((await completion).status(), 200);
    await detail.getByText(/登记首联/).waitFor();
    await calendarSession.ctx.close();
    passed("sales inquiry calendar includes assigned and completed tasks, deduplicates owned and assigned originals, protects source text, and opens the exact actionable task");

    const { ingestWebsiteLead, reviewWebsiteLead } = await import("../../../src/lib/website-leads.ts");
    const website = await ingestWebsiteLead(db, owner.id, {
      leadId: "00000000-0000-4000-8000-000000000001", source: "primary.example.invalid", siteKey: "primary.example.invalid",
      contract: "example-site/1", submitPath: "/contact", submittedAt: "2026-01-01T00:00:00Z",
      name: "测试买家", email: "role-board@buyer-fixture.invalid", phone: "15000000000", message: "请提供生产线报价",
    });
    const review = { operationKey: "role-board-qualified", expectedVersion: 0, outcome: "qualified", reason: "已核实测试询价" };
    await reviewWebsiteLead(db, BigInt(website.id), owner.id, review);
    await reviewWebsiteLead(db, BigInt(website.id), owner.id, review);
    const customer = await db.customer.create({data:{
      userId:owner.id, ownerId:owner.id, customerName:"官网交接测试客户",
      email:"role-board@buyer-fixture.invalid",
    }});
    const {convertWebsiteCustomer} = await import("../../../src/lib/website-customer-conversion.ts");
    await convertWebsiteCustomer(db, BigInt(website.id), owner.id, {
      mode:"link", operationKey:"role-board-linked", expectedReviewerId:String(owner.id),
      expectedVersion:1, customerId:String(customer.id), identityEvidence:"已核实项目对接人", confirmIdentity:true,
    });
    const webTask = await db.firstContactTask.findUniqueOrThrow({ where: { websiteLeadId: BigInt(website.id) } });
    const ops = await signedIn(managerCookie, 1440);
    const salesSession = await signedIn(salesCookie, 390);
    await ops.page.goto(origin + "/dashboard/operations");
    await ops.page.getByRole("heading", { name: "运营工作台" }).waitFor();
    await ops.page.getByRole("navigation", {name: "团队询盘进度"}).getByRole("link", {name: /待指派/}).click();
    const webRow = page => page.getByRole("article", { name: "首联任务 " + webTask.id, exact: true });
    const opsRow = webRow(ops.page), salesRow = webRow(salesSession.page);
    await opsRow.getByLabel("接手业务员").selectOption(String(sales.id));
    await opsRow.getByLabel("交给业务员的需求摘要").fill("客户需要生产线报价，周五确认产能");
    await opsRow.getByRole("button", {name: "确认指派"}).click();
    await opsRow.waitFor({state: "detached"});
    await salesSession.page.goto(origin + "/dashboard");
    await salesSession.page.getByRole("heading", {name: "我的工作台"}).waitFor();
    assert.equal(await salesSession.page.getByRole("heading", {name: "运营工作台"}).count(), 0);
    await salesSession.page.getByRole("link", {name: /待我接手/}).click();
    await salesRow.getByText(/客户需要生产线报价/).waitFor();
    await salesRow.getByRole("button", {name: "确认接手询盘"}).click();
    const now = Date.now();
    const localMinute = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,16);
    await fillContact(salesRow, "客户确认两班生产", localMinute(now - 3600000), localMinute(now));
    await salesRow.getByRole("button", {name: "确认已首联"}).click();
    await salesRow.getByText("客户确认两班生产", {exact:true}).waitFor();
    await ops.page.getByRole("link", {name: /到期询盘跟进/}).click();
    await opsRow.getByText("客户确认两班生产", {exact:true}).waitFor();
    await opsRow.getByText(/下次跟进.*发送项目报价/).waitFor();
    const {contactStates} = await import("../../../src/lib/customers/timeline.ts");
    const dates = (await contactStates([customer])).get(customer.id);
    assert.equal(dates.lastManualAt, new Date(localMinute(now - 3600000) + ":00+08:00").toISOString());
    assert.equal(dates.nextAppointmentAt, new Date(localMinute(now) + ":00+08:00").toISOString());
    assert.equal((await db.customer.findUniqueOrThrow({where:{id:customer.id}})).ownerId, owner.id);
    await salesSession.page.goto(origin + "/dashboard");
    await salesSession.page.getByRole("link", {name:/到期询盘跟进/}).click();
    await salesRow.getByLabel("本次跟进结果").fill("已发送报价");
    await salesRow.getByRole("button", {name:"保存跟进结果"}).click();
    await salesRow.waitFor({state:"detached"});
    await ops.page.goto(origin + path + "?task=" + webTask.id);
    await opsRow.getByText(/已跟进.*已发送报价/).waitFor();
    assert(!(await (await api(path + "?task=" + webTask.id, colleagueCookie)).text()).includes(webTask.peer));
    const logged = await db.firstContactTask.findUniqueOrThrow({where:{id:webTask.id}});
    assert(logged.acceptedAt && logged.contactedAt && logged.nextAt && logged.followedAt);
    assert.equal(logged.doneBy, sales.id);
    assert.equal(logged.note, "客户确认两班生产");
    assert.equal((await contactStates([customer])).get(customer.id).nextAppointmentAt, null);
    await ops.ctx.close();
    await salesSession.ctx.close();
    passed("reviewed website inquiry from both role homepages through assignment, acknowledgement, first contact, due follow-up and shared outcome");
    for (const width of [1440, 390]) {
      const item = await task("browser-" + width);
      const manager = await signedIn(managerCookie, width);
      const row = manager.page.getByRole("article", {
        name: "首联任务 " + item.id,
        exact: true,
      });
      await row.getByLabel("接手业务员").selectOption(String(sales.id));
      await row.getByLabel("交给业务员的需求摘要").fill("请确认图纸要求");
      const assigned = manager.page.waitForResponse(
        (r) => r.url().endsWith(endpoint) && r.request().method() === "POST",
      );
      await row.getByRole("button", { name: "确认指派" }).click();
      assert.equal((await assigned).status(), 200);
      await row.waitFor({ state: "detached" });
      await manager.ctx.close();
      const rep = await signedIn(salesCookie, width);
      const mine = rep.page.getByRole("article", {
        name: "首联任务 " + item.id,
        exact: true,
      });
      assert.equal(await mine.getByRole("link").count(), 0);
      await mine.getByRole("button", {name: "确认接手询盘"}).click();
      await fillContact(mine, "电话确认了需求，客户要求补充图纸。");
      const completed = rep.page.waitForResponse(
        (r) => r.url().endsWith(endpoint) && r.request().method() === "POST",
      );
      await mine.getByRole("button", { name: "确认已首联" }).click();
      assert.equal((await completed).status(), 200);
      await mine.getByText(/实际首联 ·/).waitFor();
      await rep.page.getByRole("link", { name: /已登记首联/ }).click();
      await rep.page.getByText(item.peer, { exact: true }).waitFor();
      await rep.ctx.close();
      passed(
        "first-contact manager assignment and salesperson confirmation at " +
          width +
          "px",
      );
    }
  } finally {
    await browser.close();
  }
  const other = await db.mailAccount.findFirst({ where: { userId: owner.id, email: "info@primary.example.invalid", deletedAt: null } })
    ?? await createBox("info@primary.example.invalid");
  const planned = "We plan to buy a small conveyor for the teaching lab.";
  async function deliverPlan(binding, key, second, changes = {}, incrementalIntake = true) {
    const peer = key + "@plan.example";
    await persistFetchedMessages({
      userId: owner.id, accountId: binding.id, mailboxVersion: binding.connectionVersion, incrementalIntake,
      messages: [{ messageId: "<" + key + "@plan.example>", uid: ++sequence, fromAddress: peer, fromName: "Buyer",
        toAddress: [publicBox, other].map(b => ({ name: "Purchasing", address: b.email })), ccAddress: [],
        receivedAt: new Date("2026-01-02T15:59:45Z"), deliveryAt: new Date(Date.UTC(2026,0,2,15,59,second)),
        subject: "Vehicle manufacturing equipment", textContent: planned, htmlContent: "", isThreadReply: false, ...changes }],
    });
    return db.firstContactTask.findMany({ where: { sourceUserId: owner.id, peer } });
  }
  for (const [tag, changes] of [["earlier", {}], ["different", { textContent: planned + " Capacity doubled." }],
    ["assigned", {}], ["arrived-later", {}]]) {
    const [first] = await deliverPlan(publicBox, tag, 61);
    assert.ok(first);
    if (tag === "assigned") await db.firstContactTask.update({ where: { id: first.id }, data: { assigneeId: sales.id, assignedAt: new Date() } });
    const result = await deliverPlan(other, tag, tag === "arrived-later" ? 65 : 57, changes);
    assert.equal(result.length, 1);
    const [row] = result;
    assert.equal(row.id, first.id);
    assert.equal(row.assigneeId, tag === "assigned" ? sales.id : null);
    assert.equal(row.lane, tag === "earlier" ? other.email : publicBox.email);
    assert.equal(row.anchorId !== first.anchorId, tag === "earlier");
    assert.equal(row.sourceMessageId !== first.sourceMessageId, tag === "earlier");
    assert.deepEqual(await deliverPlan(other, tag, 55), result);
  }
  assert.equal((await deliverPlan(publicBox, "backfill-plan", 57, {}, false)).length, 0);
  assert.equal((await deliverPlan(publicBox, "backfill-plan", 57)).length, 0);
  assert.equal((await deliverPlan(publicBox, "reply-plan", 57, { isThreadReply: true })).length, 0);
  passed("fresh planned purchase uses the earlier identical public mirror across midnight, preserving assigned tasks, historical imports and changed originals");
  const inbound = {
    uid: ++sequence, messageId: "<inbound@buyer.invalid>", fromAddress: "buyer@buyer.invalid", fromName: "Buyer",
    toAddress: [{ name: "", address: privateBox.email }], ccAddress: [], receivedAt: new Date("2026-01-05T05:03:00Z"),
    deliveryAt: new Date("2026-01-05T05:03:09Z"), subject: "Re: Fw: Vehicle parts", textContent: "Thank you.",
    htmlContent: "", isThreadReply: true, inReplyTo: "<sent@fixture.invalid>", attachmentDetails: [], attachmentCount: 0,
  };
  const capture = (binding, messages, validity = 51n, previousValidity = binding.uidValidity) => persistFetchedMessages({
    userId: binding.userId, accountId: binding.id, mailboxVersion: binding.connectionVersion,
    archiveInbox: { validity, previousValidity }, incrementalIntake: true, messages,
  });
  for (const binding of [privateBox, mirror]) {
    assert.equal((await capture(binding, [inbound])).savedCount, 1);
    assert.equal((await capture(binding, [inbound])).savedCount, 0);
    const where = { accountId: binding.id, userId: binding.userId, kind: "inbox", uid: inbound.uid, validity: 51n };
    const [row] = await db.mailFolderMessage.findMany({ where });
    assert.equal(await db.mailFolderMessage.count({ where }), 1);
    assert.equal(row.recipients.inReplyTo, inbound.inReplyTo);
    assert.equal(row.replyHeaderKey, createHash("sha256").update(inbound.inReplyTo).digest("hex"));
    assert.equal(row.folderKey, createHash("sha256").update("INBOX").digest("hex"));
    assert.equal(+row.mailboxAt, +inbound.deliveryAt);
    assert.equal(row.version, binding.archiveGeneration);
    assert.equal(row.text, inbound.textContent);
  }
  const conflict = { ...inbound, messageId: "<conflict@buyer.invalid>" };
  await assert.rejects(capture(privateBox, [conflict]), /UID 不一致/);
  await assert.rejects(capture(privateBox, [conflict], 52n, 999999n), /游标已变化/);
  assert.equal(await db.mailMessage.count({ where: { accountId: privateBox.id, messageId: conflict.messageId } }), 0);
  const secondUid = { ...inbound, uid: ++sequence, textContent: "A separate copy." };
  assert.equal((await capture(privateBox, [secondUid])).savedCount, 0);
  assert.equal(await db.mailFolderMessage.count({ where: { accountId: privateBox.id, messageId: inbound.messageId } }), 2);
  await capture(privateBox, [{ ...conflict, inReplyTo: undefined }], 52n);
  const rotated = await db.mailFolderMessage.findFirstOrThrow({ where: { accountId: privateBox.id, messageId: conflict.messageId } });
  assert.equal(rotated.replyHeaderKey, null);
  assert.equal(rotated.recipients.threadReply, true);
  passed("inbox originals preserve direct parents for both bindings, resist conflicting UIDs, and replay across validity changes");
}
