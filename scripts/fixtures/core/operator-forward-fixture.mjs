import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { DomUtils, parseDocument } from "htmlparser2";
import { startOperatorForwardTracking, registerOperatorForwards } from "../../../src/lib/customer-mail/operator-forward-worker.ts";
import { mailEvents } from "../../../src/lib/customer-mail/classify.ts";
import { inquiryReviewFile } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { salesSourceStamps } from "../../../src/lib/customer-mail/reviewed-sales.ts";
import { localFolder, openReviewDatabase } from "../../../src/lib/customer-mail/store.ts";

export async function verifyOperatorForwardFixture({ db, origin, accountId, owner, sales, api, managerCookie, salesCookie, login, passed }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  const box = await db.mailAccount.findUniqueOrThrow({ where: { id: BigInt(accountId) } });
  const colleague = await db.user.create({ data: {
    username: "forward-cc-recipient", email: "associate@staff-fixture.invalid", passwordHash: owner.passwordHash,
    teamRole: "sales", role: "user",
  } });
  const activation = new Date("2024-02-12T09:00:00Z");
  const received = new Date("2024-02-12T08:00:00Z");
  const sent = new Date("2024-02-12T10:00:00Z");
  const now = new Date("2024-02-12T10:30:00Z");
  await db.collectionPlan.create({ data: {
    accountId: box.id, userId: box.userId, enabled: true, enabledAt: activation, nextRunAt: now,
    connectionVersion: box.connectionVersion, replayAt: now,
  } });
  const taskIds = [];
  const archiveIds = [];
  const inboxIds = [];
  const eventIds = [];
  const departureCustomers = [];
  let personal;
  let sequence = 0;
  async function archive(kind, data) {
    const row = await db.mailFolderMessage.create({ data: {
      userId: box.userId, accountId: box.id, kind, folder: "fixture-forward",
      version: box.archiveGeneration, folderKey: "d".repeat(64), validity: 1n, uid: ++sequence, html: "", ...data,
    } });
    archiveIds.push(row.id);
    return row;
  }
  async function seed(label, recipients, options = {}) {
    const peer = `${label}@new-purchase.invalid`;
    const subject = `Truck plant request ${label}`;
    const body = options.body ?? `We need to build a truck assembly line in ${label}. Please send a quotation for our chassis production equipment.`;
    const incoming = options.live ? await db.mailMessage.create({ data: {
      userId: owner.id, accountId: box.id, sourceArchiveGeneration: box.archiveGeneration,
      fromAddress: peer, subject, textContent: body, receivedAt: received, deliveryAt: received,
      toAddress: [{ address: box.email }], messageId: `<${label}@new-purchase.invalid>`,
      isThreadReply: options.reply === true,
      attachmentDetails: options.attachments,
    } }) : await archive("inbox", {
      sender: peer, subject, text: body, occurredAt: received, mailboxAt: received,
      recipients: { to: [{ address: box.email }], ...(options.reply && { inReplyTo: "<prior-request@example.invalid>" }) },
      messageId: `<${label}@new-purchase.invalid>`,
    });
    if (options.live) inboxIds.push(incoming.id);
    const event = await db.inquiryMailEvent.create({ data: {
      userId: owner.id, accountId: box.id, generation: box.archiveGeneration, type: "inquiry", archiveId: options.live ? null : incoming.id,
      occurredAt: received, peer, subject, reason: "fixture",
      fingerprint: createHash("sha256").update(incoming.messageId).digest("hex"),
    } });
    eventIds.push(event.id);
    const task = await db.firstContactTask.create({ data: {
      sourceUserId: owner.id, groupKey: "forward-fixture/" + label, anchorId: event.id, peer, lane: box.email, basis: "运营公共收件",
      ...(options.live && { sourceMessageId: incoming.id }),
      ...(options.assignee && { assigneeId: options.assignee, assignedAt: received }),
    } });
    taskIds.push(task.id);
    const forward = await archive("sent", {
      sender: box.email, subject: `${options.prefix || "Fw:"} ${subject}`,
      text: `From: ${peer}\n\n${body}`, occurredAt: options.sent || sent, mailboxAt: options.sent || sent,
      recipients: { ...recipients, inReplyTo: incoming.messageId }, messageId: `<forward-${label}@example.invalid>`,
    });
    return { task, forward, incoming };
  }
  const primary = { address: sales.email };
  const cc = { address: colleague.email };
  const same = { to: [primary], cc: [cc] };
  async function formerCustomer(name, email) {
    const customer = await db.customer.create({ data: {
      customerName: name, email, userId: colleague.id, ownerId: colleague.id,
    } });
    departureCustomers.push(customer.id);
    return customer;
  }
  try {
    await startOperatorForwardTracking(activation);
    const recommendationBody = "We need a new truck assembly line.\nProject site country: Vietnam";
    const recommendation = await seed("territory-recommendation", same, { body: recommendationBody, sent: received });
    const currentOwner = await seed("current-owner-priority", same, { body: recommendationBody, sent: received });
    const currentCustomer = await db.customer.create({ data: {
      customerName: "Fixture confirmed owner priority", email: currentOwner.task.peer, userId: sales.id, ownerId: sales.id,
    } });
    departureCustomers.push(currentCustomer.id);
    const noProjectCountry = await seed("company-country-only", same, { body: "Company country: Vietnam", sent: received });
    const conflicting = await seed("ambiguous-project-country", same, {
      body: `${recommendationBody}\nInstallation country: Canada`, sent: received,
    });
    const replyCountry = await seed("old-thread-country", same, { body: recommendationBody, reply: true, sent: received });
    const attachmentCountry = await seed("territory-attachment", same, {
      body: "Please quote the project described in the attached requirement.", sent: received, live: true,
      attachments: [{ name: "scope.txt", mime: "text/plain", status: "preview", preview: "项目落地国家：越南" }],
    });
    const unassignedTaskHtml = async (task, cookie = managerCookie) => (
      await (await api(`/dashboard/followups/first-contact?task=${task.id}`, cookie)).text()
    ).replaceAll("<!-- -->", "");
    assert.match(await unassignedTaskHtml(recommendation.task), /项目落地国家 · 越南（采购原信正文） · 推荐转发给 forward-cc-recipient/);
    assert.match(await unassignedTaskHtml(attachmentCountry.task), /项目落地国家 · 越南（采购原信附件 1） · 推荐转发给 forward-cc-recipient/);
    assert.doesNotMatch(await unassignedTaskHtml(recommendation.task, salesCookie), /推荐转发给/);
    const currentOwnerHtml = await unassignedTaskHtml(currentOwner.task);
    assert.match(currentOwnerHtml, /客户现有负责人 · audit-sales/);
    assert.doesNotMatch(currentOwnerHtml, /推荐转发给/);
    assert.doesNotMatch(await unassignedTaskHtml(noProjectCountry.task), /推荐转发给/);
    assert.doesNotMatch(await unassignedTaskHtml(replyCountry.task), /推荐转发给/);
    assert.match(await unassignedTaskHtml(conflicting.task), /采购原信的项目落地国家待核对/);
    for (const fixture of [recommendation, attachmentCountry, currentOwner]) {
      assert.equal((await db.firstContactTask.findUniqueOrThrow({ where: { id: fixture.task.id } })).assigneeId, null);
      assert.equal(await db.operatorForwardReceipt.count({ where: { taskId: fixture.task.id } }), 0);
    }
    passed("operations sees configured project country recommendations for new buyers while confirmed ownership wins and rendering never assigns or forwards");
    const clear = await seed("clear", { to: [primary], cc: [cc, primary,
      { address: "outside@staff-fixture.invalid" }, { address: "OUTSIDE@staff-fixture.invalid" }],
      bcc: [{ address: "hidden@staff-fixture.invalid" }] }, { reply: true });
    const multiple = await seed("multiple", { to: [primary, cc] });
    const current = await seed("assigned", same, { assignee: colleague.id });
    const conflict = await seed("ownership", same);
    const conflictingCustomer = await formerCustomer("Former customer forwarded", conflict.task.peer);
    const customerToReview = await formerCustomer("Former customer needs review", multiple.task.peer);
    await formerCustomer("Former customer without transfer", "no-transfer@example.invalid");
    const continuedCustomer = await formerCustomer("Former customer accepted", "continued@example.invalid");
    const auto = await seed("automatic-matter", same);
    const newBuyer = await seed("new-buyer-live", same, { live: true });
    const threadReply = await seed("buyer-thread-live", same, { live: true, reply: true });
    const replay = await archive("sent", {
      sender: box.email, subject: newBuyer.forward.subject, text: newBuyer.forward.text,
      occurredAt: new Date(+sent + 1_000), mailboxAt: new Date(+sent + 1_000),
      recipients: { ...same, inReplyTo: newBuyer.incoming.messageId }, messageId: "<manual-repeat@example.invalid>",
    });
    const autoCustomer = await formerCustomer("Known customer with verified forward", auto.task.peer);
    await db.customer.update({ where: { id: autoCustomer.id }, data: { ownerId: sales.id } });
    const old = await seed("older", same, { sent: new Date(+activation - 1_000) });
    const reply = await seed("reply", same, { prefix: "Re: Fw:" });
    await syncOperations("increment", { pages: 500, work: 10000 });
    assert.equal(await registerOperatorForwards(now), 8);
    assert.equal(await registerOperatorForwards(now), 0);
    const receipts = await db.operatorForwardReceipt.findMany({ where: { archiveId: { in: archiveIds } } });
    const receipt = forward => receipts.find(row => row.archiveId === forward.id);
    assert.equal(receipt(clear.forward).status, "assigned");
    assert.equal(receipt(clear.forward).taskId, clear.task.id);
    assert.match(receipt(clear.forward).requestHref, /^\/dashboard\/mail\/archive\?id=/);
    assert.equal(receipt(clear.forward).primaryUserId, sales.id);
    assert.deepEqual(receipt(clear.forward).notifiedUserIds, [String(colleague.id)]);
    assert.equal(receipt(multiple.forward).status, "recipient_pending");
    assert.equal(receipt(current.forward).status, "task_conflict");
    assert.equal(receipt(conflict.forward).status, "owner_conflict");
    assert.equal(receipt(old.forward), undefined);
    assert.equal(receipt(reply.forward), undefined);
    const automatic = receipt(auto.forward);
    assert.equal(automatic.status, "assigned_matter");
    assert.equal(automatic.customerId, autoCustomer.id);
    assert.equal(automatic.primaryUserId, sales.id);
    const automaticMatter = await db.salesMatter.findUniqueOrThrow({ where: { id: automatic.matterId } });
    assert.equal(automaticMatter.customerId, autoCustomer.id);
    assert.equal(automaticMatter.legacyTaskId, auto.task.id);
    assert.equal(automaticMatter.receivedAt.toISOString(), received.toISOString());
    assert.equal(automaticMatter.acceptedAt, null);
    assert.equal(automaticMatter.firstContactAt, null);
    assert.equal(await db.salesMatter.count({ where: { customerId: autoCustomer.id } }), 1);
    const newReceipt = receipt(newBuyer.forward);
    assert.equal(newReceipt.status, "assigned_matter");
    assert.equal(newReceipt.customerId, null);
    assert.equal(newReceipt.primaryUserId, sales.id);
    assert.deepEqual(newReceipt.notifiedUserIds, [String(colleague.id)]);
    assert.match(newReceipt.requestHref, /^\/dashboard\/mail\/evidence\?/);
    assert.equal(receipt(replay).status, "same_matter");
    assert.equal(receipt(replay).matterId, newReceipt.matterId);
    assert.equal(receipt(threadReply.forward).status, "assigned");
    assert.equal(receipt(threadReply.forward).matterId, null);
    const pending = await db.salesMatter.findUniqueOrThrow({ where: { id: newReceipt.matterId } });
    assert.equal(pending.customerId, null);
    assert.equal(pending.contactEmail, newBuyer.task.peer);
    assert.equal(pending.legacyTaskId, newBuyer.task.id);
    assert.equal(pending.receivedAt.toISOString(), received.toISOString());
    assert.equal(await db.salesMatter.count({ where: { contactEmail: pending.contactEmail } }), 1);
    assert.equal(await db.customer.count({ where: { email: pending.contactEmail } }), 0);
    const task = await db.firstContactTask.findUniqueOrThrow({ where: { id: clear.task.id } });
    assert.equal(task.assigneeId, sales.id);
    assert.equal(task.assignedAt.toISOString(), sent.toISOString());
    assert.equal(task.contactedAt, null);
    assert.equal(task.doneAt, null);
    const salesTask = "/dashboard/followups/first-contact?task=" + task.id;
    assert.match(await (await api(salesTask, salesCookie)).text(), /clear@new-purchase\.invalid/);
    const colleagueCookie = await login(colleague);
    assert.doesNotMatch(await (await api(salesTask, colleagueCookie)).text(), /clear@new-purchase\.invalid/);
    const url = "/dashboard/operations/mail-forwards";
    const operators = await api(url, managerCookie);
    assert.equal(operators.status, 200);
    const page = await operators.text();
    assert.match(page, /已登记分配，待业务员接手/);
    assert.match(page, /客户负责人冲突，待核对/);
    assert.match(page, /核对采购原信/);
    assert.match(page, /抄送知会 forward-cc-recipient/);
    assert.match(page, /抄送知会 forward-cc-recipient、outside@staff-fixture\.invalid（未关联业务员）/);
    assert.doesNotMatch(page, /hidden@staff-fixture\.invalid|outside@staff-fixture\.invalid（未关联业务员）、outside@/);
    assert.equal((await api(url, salesCookie)).status, 307);
    assert.match(page, /客户身份待核/);
    const buyerWork = `/dashboard?view=workbench&matter=${pending.id}`;
    const pendingHtml = await (await api(buyerWork, salesCookie)).text();
    assert.match(pendingHtml, /客户身份待核/);
    assert.match(pendingHtml, /24 小时响应时限/);
    assert.doesNotMatch(await (await api(buyerWork, colleagueCookie)).text(), /Truck plant request new-buyer-live/);
    assert.doesNotMatch(await (await api("/dashboard/followups/first-contact?status=waiting", salesCookie)).text(), /new-buyer-live@new-purchase\.invalid/);
    passed("new exact live buyer enters one identity-pending purchase, without customer creation or Cc access; thread replies stay in first-contact review");
    passed("operator forward uses exact original and sole To, journals Cc separately, preserves owners and does not replay assignments");
    const automaticTitle = "Truck plant request automatic-matter";
    const autoWorkbench = "/dashboard?view=workbench&matter=" + automaticMatter.id;
    assert.ok((await (await api(autoWorkbench, salesCookie)).text()).includes(automaticTitle));
    assert.ok(!(await (await api(autoWorkbench, colleagueCookie)).text()).includes(automaticTitle));
    assert.ok(!(await (await api("/dashboard/followups/first-contact?status=waiting", salesCookie)).text()).includes(auto.task.peer));
    passed("exact operator forward opens a single purchase for the existing owner without a separate first-contact reminder");

    const departures = "/api/followups/sales-departures";
    const departureList = `/dashboard/operations/sales-departures?person=${colleague.id}`;
    const departure = { userId: String(colleague.id), day: "2024-02-12" };
    assert.equal((await api(departures, salesCookie, "POST", departure)).status, 403);
    assert.equal((await api(departureList, salesCookie)).status, 307);
    assert.equal((await api(departures, managerCookie, "POST", { ...departure, day: "2024-02-30" })).status, 400);
    const registrations = await Promise.all([
      api(departures, managerCookie, "POST", departure),
      api(departures, managerCookie, "POST", departure),
    ]);
    assert.deepEqual(registrations.map(response => response.status), [200, 200]);
    assert.equal((await api(departures, managerCookie, "POST", { ...departure, day: "2024-02-11" })).status, 409);
    assert.equal(await db.salesDepartureCustomer.count({ where: { userId: colleague.id } }), 4);
    assert.equal(receipt(conflict.forward).customerId, conflictingCustomer.id);
    assert.equal(receipt(multiple.forward).customerId, customerToReview.id);
    assert.equal((await db.customer.findUnique({ where: { id: conflictingCustomer.id } })).ownerId, colleague.id);
    const afterDeparture = await unassignedTaskHtml(recommendation.task);
    assert.match(afterDeparture, /负责区域待配置或确认/);
    assert.doesNotMatch(afterDeparture, /推荐转发给/);

    const project = await db.procurementProject.create({ data: {
      customerId: conflictingCustomer.id, title: "Plant handover", createdBy: owner.id, locations: [],
    } });
    for (const title of ["Drawings still due", "Assembly still due"]) {
      await db.salesMatter.create({ data: {
        title, summary: title, receivedAt: received, assigneeId: colleague.id,
        customerId: conflictingCustomer.id, projectId: project.id, actions: { create: {
          title, kind: "对客承诺", waitFor: "我方", dueAt: now, originalDueAt: now,
        } },
      } });
    }
    await db.customer.update({ where: { id: continuedCustomer.id }, data: { ownerId: sales.id } });
    await db.dossierHandoff.create({ data: {
      operationKey: "00000000-0000-4000-8000-000000000003", sourceUserId: owner.id, dossierId: "departure-fixture",
      identityStamp: "d".repeat(64), customerId: continuedCustomer.id, previousOwnerId: colleague.id,
      ownerId: sales.id, createdCustomer: false, assignedAt: sent, acceptedAt: now,
    } });
    const report = await api(departureList, managerCookie);
    assert.equal(report.status, 200);
    const reportHtml = (await report.text()).replaceAll("<!-- -->", "");
    for (const label of ["全部客户 4", "尚未发现转交 1", "已转发待接续 1", "已有接续回执 1", "归属待核 1"])
      assert.ok(reportHtml.includes(label), `Expected departure count: ${label}`);
    const forwarded = await (await api(departureList + "&status=forwarded", managerCookie)).text();
    assert.match(forwarded, /Former customer forwarded/);
    assert.match(forwarded, /Plant handover/);
    assert.match(forwarded, /Drawings still due/);
    assert.match(forwarded, /Assembly still due/);
    assert.match(forwarded, /查看转发原件/);
    assert.doesNotMatch(forwarded, /Former customer needs review/);
    passed("departure registration is idempotent and manager scoped; distinct customers show missing, forwarded, accepted or conflicting evidence and retain open commitments");

    personal = await db.mailAccount.create({ data: {
      userId: sales.id, email: sales.email, imapHost: box.imapHost, password: "fixture",
    } });
    async function sendReply(subject, address, at, original = clear.incoming) {
      const outgoing = await archive("sent", {
        accountId: personal.id, userId: sales.id, version: personal.archiveGeneration,
        sender: personal.email, subject, text: "Received the specifications. I will send the drawings.", occurredAt: at, mailboxAt: at,
        recipients: { to: [{ address }], inReplyTo: original.messageId },
        messageId: `<first-reply-${sequence}@example.invalid>`,
      });
      const evidence = mailEvents(personal, outgoing, outgoing.id);
      for (const entry of evidence)
        eventIds.push((await db.inquiryMailEvent.create({ data: entry })).id);
      return outgoing;
    }
    await sendReply("Re: Internal confirmation", box.email, sent);
    const calendarTask = async (cookie, day, mode = "due") => {
      const response = await api("/dashboard?view=inquiries&mode=" + mode + "&year=2024&date=2024-02-" + day, cookie);
      assert.equal(response.status, 200);
      const root = parseDocument(await response.text());
      const links = DomUtils.getElementsByTagName("a", root.children, true).filter(a => {
        const link = new URL(a.attribs.href || "/", origin);
        return link.pathname === "/dashboard/followups/first-contact" && link.searchParams.get("task") === String(task.id);
      });
      assert.ok(links.length <= 1);
      return links.length ? DomUtils.textContent(links[0].parent) : "";
    };
    assert.match(await calendarTask(managerCookie, "13"), /24 小时响应时限/);
    const personalDeadline = await calendarTask(salesCookie, "13");
    assert.match(personalDeadline, /已采集邮件中尚未发现对应回复/);
    assert.doesNotMatch(personalDeadline, /Truck plant request clear/);
    assert.equal(await calendarTask(colleagueCookie, "13"), "");
    assert.equal(await calendarTask(salesCookie, "12", "communication"), "");
    const beforeReply = await (await api(salesTask, salesCookie)).text();
    assert.match(beforeReply, /24 小时响应时限/);
    assert.match(beforeReply, /已采集邮件中尚未发现对应回复/);
    const firstContactApi = "/api/followups/first-contact";
    const customerDeadline = { id: String(task.id), action: "customer_deadline", previous: null,
      at: "2024-02-12T12:00:00Z", evidence: "Fixture buyer explicitly requested a reply by 20:00 Beijing time" };
    assert.equal((await api(firstContactApi, colleagueCookie, "POST", customerDeadline)).status, 404);
    assert.equal((await api(firstContactApi, managerCookie, "POST", customerDeadline)).status, 200);
    assert.equal((await api(firstContactApi, salesCookie, "POST", customerDeadline)).status, 200);
    const originalDeadline = await db.firstContactCustomerDeadline.findFirstOrThrow({ where: { taskId: task.id } });
    assert.equal(originalDeadline.recordedBy, owner.id);
    assert.equal(await db.firstContactCustomerDeadline.count({ where: { taskId: task.id } }), 1);
    const revisedDeadline = { ...customerDeadline, at: "2024-02-12T12:30:00Z", evidence: "Fixture buyer confirmed deadline extension" };
    assert.equal((await api(firstContactApi, salesCookie, "POST", revisedDeadline)).status, 409);
    assert.equal((await api(firstContactApi, salesCookie, "POST", { ...revisedDeadline, previous: String(originalDeadline.id) })).status, 200);
    assert.equal(await db.firstContactCustomerDeadline.count({ where: { taskId: task.id } }), 2);
    const withDeadline = await (await api(salesTask, salesCookie)).text();
    assert.match(withDeadline, /客户明确截止/);
    assert.match(withDeadline, /Fixture buyer confirmed deadline extension/);
    assert.match(withDeadline, /响应提醒已到/);
    assert.equal(await calendarTask(salesCookie, "13"), "");
    assert.match(await calendarTask(salesCookie, "12"), /客户截止/);
    passed("earlier customer deadlines are confirmed explicitly, retained on correction, and respect task scope");
    const autoOps = `/dashboard/operations?matter=${automaticMatter.id}`;
    assert.equal((await api(firstContactApi, managerCookie, "POST", {
      ...customerDeadline, id: String(auto.task.id),
    })).status, 200);
    for (const [path, cookie] of [[autoOps, managerCookie], [autoWorkbench, salesCookie]]) {
      const html = (await (await api(path, cookie)).text()).replaceAll("<!-- -->", "");
      assert.match(html, /邮箱收件（北京时间）<\/dt><dd>2024-02-12 16:00/);
      assert.match(html, /24 小时响应时限（北京时间）<\/dt><dd>2024-02-13 16:00/);
      assert.match(html, /客户明确截止 2024-02-12 20:00/);
      assert.match(html, /响应提醒已到/);
    }
    await sendReply("Re: Automatic matter verified buyer reply", auto.task.peer, new Date(+sent + 6 * 60 * 1000), auto.incoming);
    for (const [path, cookie] of [[autoOps, managerCookie], [autoWorkbench, salesCookie]]) {
      const html = await (await api(path, cookie)).text();
      assert.match(html, /核实对客邮件回复/);
      assert.doesNotMatch(html, /响应提醒已到/);
    }
    assert.equal((await db.firstContactTask.findUniqueOrThrow({ where: { id: auto.task.id } })).contactedAt, null);
    passed("auto-created matter inherits the initial receipt and customer deadline in both roles, then stops reminding on verified response");
    const outgoing = await sendReply("Re: verified buyer reply", task.peer, new Date(+sent + 5 * 60 * 1000));
    for (const cookie of [managerCookie, salesCookie]) {
      assert.equal(await calendarTask(cookie, "12"), "");
      assert.match(await calendarTask(cookie, "12", "communication"), /已核实对客邮件回复/);
    }
    passed("forward calendar keeps internal mail pending, moves revised deadlines, protects original scope and resolves only on buyer reply");
    const withReply = await (await api(salesTask, salesCookie)).text();
    assert.match(withReply, /已核实对客邮件回复/);
    assert.match(withReply, /查看发件原件/);
    assert.ok(withReply.includes(`/dashboard/mail/archive?id=${outgoing.id}`));
    assert.doesNotMatch(withReply, /响应提醒已到/);
    const operationReply = await (await api(salesTask, managerCookie)).text();
    assert.match(operationReply, /已核实对客邮件回复/);
    assert.doesNotMatch(operationReply, /查看发件原件/);
    await db.firstContactTask.update({ where: { id: task.id }, data: {
      acceptedAt: sent, doneAt: outgoing.occurredAt, doneBy: sales.id, contactedAt: outgoing.occurredAt, contactMethod: "邮件",
      nextStep: "Verify next-day rail parameters", nextAt: new Date("2024-02-13T03:00:00Z"),
    } });
    try {
      assert.match(await calendarTask(salesCookie, "12", "communication"), /已核实对客邮件回复/);
      assert.match(await calendarTask(salesCookie, "13"), /Verify next-day rail parameters/);
      assert.equal(await calendarTask(colleagueCookie, "13"), "");
      await db.firstContactTask.update({ where: { id: task.id }, data: { followedAt: new Date("2024-02-13T02:00:00Z") } });
      assert.match(await calendarTask(managerCookie, "13"), /已登记跟进/);
    } finally {
      await db.firstContactTask.update({ where: { id: task.id }, data: {
        acceptedAt: null, doneAt: null, doneBy: null, contactedAt: null, contactMethod: null,
        nextStep: null, nextAt: null, followedAt: null,
      } });
    }
    passed("verified reply and same-minute email registration count once while the appointment retains its independent outcome");
    assert.deepEqual(await db.firstContactTask.findUniqueOrThrow({ where: { id: task.id } }), task);
    passed("verified buyer reply is separate from a forwarded assignment, internal acknowledgement and manual first-contact completion");

    const historicalCustomer = await formerCustomer("Historical owner before forward tracking", old.task.peer);
    await db.customer.update({ where: { id: historicalCustomer.id }, data: { email: "billing-primary@buyer-fixture.invalid" } });
    const historicalContact = await db.customerContact.create({ data: {
      customerId: historicalCustomer.id, userId: colleague.id, name: "Historical equipment buyer", email: old.task.peer,
    } });
    const personalBuyerCopy = await archive("inbox", {
      accountId: personal.id, userId: sales.id, version: personal.archiveGeneration,
      sender: old.task.peer, subject: old.incoming.subject, text: old.incoming.text, occurredAt: received,
      mailboxAt: received, recipients: { to: [{ address: personal.email }] }, messageId: old.incoming.messageId,
    });
    const privateReply = await sendReply("Re: Historical buyer reply", old.task.peer, now, personalBuyerCopy);
    await db.inquiryMailEvent.deleteMany({ where: { archiveId: privateReply.id } });
    const pendingForward = await archive("sent", {
      sender: box.email, subject: old.forward.subject, text: old.forward.text,
      occurredAt: old.forward.occurredAt, mailboxAt: old.forward.mailboxAt,
      recipients: { to: [{ address: "unregistered@staff.example.invalid" }], inReplyTo: old.incoming.messageId },
      messageId: "<unregistered-recipient@example.invalid>",
    });
    const externalForward = await archive("sent", {
      sender: box.email, subject: old.forward.subject, text: old.forward.text,
      occurredAt: old.forward.occurredAt, mailboxAt: old.forward.mailboxAt,
      recipients: { to: [{ address: "independent-supplier@outside-company.invalid" }], inReplyTo: old.incoming.messageId },
      messageId: "<external-recipient@example.invalid>",
    });
    const personalForwardCopy = await archive("inbox", {
      accountId: personal.id, userId: sales.id, version: personal.archiveGeneration,
      sender: old.forward.sender, subject: old.forward.subject, text: old.forward.text,
      occurredAt: old.forward.occurredAt, mailboxAt: old.forward.mailboxAt, recipients: old.forward.recipients,
      messageId: old.forward.messageId,
    });
    await sendReply(`Re: ${old.forward.subject}`, box.email, new Date(+now + 750), personalForwardCopy);
    const managedSales = await db.mailAccount.create({ data: {
      userId: owner.id, email: personal.email, imapHost: personal.imapHost, password: "fixture",
    } });
    await syncOperations("increment", { pages: 500, work: 10000 });
    const ownershipUrl = "/dashboard/operations/customer-ownership";
    try {
      const operationsHome = await (await api("/dashboard/operations", managerCookie)).text();
      assert.match(operationsHome, /核对历史客户归属/);
      const response = await api(ownershipUrl, managerCookie);
      assert.equal(response.status, 200);
      const ownership = (await response.text()).replaceAll("<!-- -->", "");
      const historyTimes = (html) => {
        const row = DomUtils.findOne(element => element.name === "li" && DomUtils.findOne(link => link.name === "a" &&
          link.attribs.href?.startsWith(`/dashboard/customers/${historicalCustomer.id}?`), element.children), parseDocument(html).children);
        assert.ok(row);
        return DomUtils.findAll(element => element.name === "time", row.children).map(element => element.attribs.datetime);
      };
      assert.match(ownership, /档案负责人 forward-cc-recipient/);
      assert.match(ownership, /转发主收件人 audit-sales/);
      assert.match(ownership, /对客回信人 audit-sales/);
      assert.match(ownership, /原件由所属邮箱查看/);
      assert.ok(ownership.includes(`/dashboard/mail/archive?id=${old.forward.id}&amp;returnTo=`));
      assert.ok(!ownership.includes(`/dashboard/mail/archive?id=${privateReply.id}`));
      assert.ok(historyTimes(ownership).includes(now.toISOString()));
      const relayReplyAt = new Date(+now + 500);
      const replyViaForward = await sendReply(`Re: ${old.forward.subject}`, old.task.peer, relayReplyAt, personalForwardCopy);
      const ownershipAfterRelay = await (await api(ownershipUrl, managerCookie)).text();
      assert.ok(historyTimes(ownershipAfterRelay).includes(relayReplyAt.toISOString()));
      assert.ok(!ownershipAfterRelay.includes(`/dashboard/mail/archive?id=${replyViaForward.id}`));
      assert.equal((await api(`/dashboard/mail/archive?id=${replyViaForward.id}`, salesCookie)).status, 200);
      assert.equal((await api(`/dashboard/mail/archive?id=${replyViaForward.id}`, managerCookie)).status, 404);
      const managedCopy = await archive("sent", {
        accountId: managedSales.id, version: managedSales.archiveGeneration, sender: replyViaForward.sender,
        subject: replyViaForward.subject, text: replyViaForward.text + "\nDifferent body",
        occurredAt: replyViaForward.occurredAt, mailboxAt: replyViaForward.mailboxAt,
        recipients: { to: replyViaForward.recipients.to }, messageId: replyViaForward.messageId,
      });
      const managedLink = `/dashboard/mail/archive?id=${managedCopy.id}`;
      assert.ok(!(await (await api(ownershipUrl, managerCookie)).text()).includes(managedLink));
      await db.mailFolderMessage.update({ where: { id: managedCopy.id }, data: { text: replyViaForward.text } });
      assert.ok((await (await api(ownershipUrl, managerCookie)).text()).includes(`${managedLink}&amp;returnTo=`));
      assert.equal((await api(managedLink, managerCookie)).status, 200);
      assert.equal((await api(managedLink, salesCookie)).status, 404);
      assert.doesNotMatch(ownership, /Known customer with verified forward/);
      assert.doesNotMatch(await (await api(ownershipUrl, salesCookie)).text(), /Historical owner before forward tracking/);
      assert.equal((await api(`/dashboard/mail/archive?id=${privateReply.id}`, managerCookie)).status, 404);
      const historicOriginal = await (await api(`/dashboard/mail/archive?id=${old.forward.id}&${new URLSearchParams({
        returnTo: `${ownershipUrl}?page=1`,
      })}`, managerCookie)).text();
      assert.match(historicOriginal, /返回来源/);
      const historicProfile = await (await api(`/dashboard/customers/${historicalCustomer.id}?${new URLSearchParams({
        returnTo: `${ownershipUrl}?page=1`,
      })}`, managerCookie)).text();
      assert.match(historicProfile, /返回历史客户归属/);
      const recipientPath = `${ownershipUrl}?status=recipient`;
      const recipientReview = await api(recipientPath, managerCookie);
      assert.equal(recipientReview.status, 200);
      const recipientHtml = await recipientReview.text();
      assert.match(recipientHtml, /企业邮箱未匹配当前业务员/);
      assert.match(recipientHtml, /Historical owner before forward tracking/);
      assert.ok(recipientHtml.includes(`/dashboard/mail/archive?id=${pendingForward.id}&amp;returnTo=`));
      assert.ok(recipientHtml.includes(`/dashboard/mail/archive?id=${old.incoming.id}&amp;returnTo=`));
      assert.ok(!recipientHtml.includes(`/dashboard/mail/archive?id=${externalForward.id}&amp;returnTo=`));
      assert.ok(!recipientHtml.includes(`/dashboard/mail/archive?id=${old.forward.id}&amp;returnTo=`));
      assert.equal((await api(recipientPath, salesCookie)).status, 307);
      assert.equal(await db.operatorForwardReceipt.count({ where: { archiveId: old.forward.id } }), 0);
      assert.equal((await db.customer.findUniqueOrThrow({ where: { id: historicalCustomer.id } })).ownerId, colleague.id);
      const duplicate = await formerCustomer("Independent purchase with shared contact", old.task.peer);
      const shared = await (await api(ownershipUrl, managerCookie)).text();
      assert.match(shared.replaceAll("<!-- -->", ""), /共享邮箱待核（[1-9]\d*）/);
      assert.doesNotMatch(shared, /Historical owner before forward tracking|Independent purchase with shared contact/);
      const identities = await (await api(`${ownershipUrl}?status=identity`, managerCookie)).text();
      assert.match(identities, /Historical owner before forward tracking/);
      assert.match(identities, /Independent purchase with shared contact/);
      const unresolvedIdentity = await (await api(recipientPath, managerCookie)).text();
      assert.ok(unresolvedIdentity.includes(`/dashboard/mail/archive?id=${pendingForward.id}&amp;returnTo=`));
      assert.doesNotMatch(unresolvedIdentity, /Historical owner before forward tracking|Independent purchase with shared contact/);
      await db.customer.delete({ where: { id: duplicate.id } });
      await db.dossierHandoff.create({ data: {
        operationKey: "00000000-0000-4000-8000-000000000004", sourceUserId: owner.id, dossierId: "ownership-review-fixture",
        identityStamp: "d".repeat(64), customerId: historicalCustomer.id, ownerId: colleague.id,
        previousOwnerId: sales.id, assignedAt: now, acceptedAt: new Date(+now + 1_000), createdCustomer: false,
      } });
      const allOwnership = await (await api(`${ownershipUrl}?status=all`, managerCookie)).text();
      assert.match(allOwnership, /Known customer with verified forward/);
      assert.match(allOwnership, /Historical owner before forward tracking/);
      assert.match(allOwnership, /接手前记录/);
      assert.doesNotMatch(await (await api(ownershipUrl, managerCookie)).text(), /Historical owner before forward tracking/);
    } finally {
      await db.mailFolderMessage.deleteMany({ where: { accountId: managedSales.id } });
      await db.mailAccount.delete({ where: { id: managedSales.id } });
      await db.customerContact.delete({ where: { id: historicalContact.id } });
      await syncOperations("increment", { pages: 500, work: 10000 });
    }
    passed("operations reviews legacy forward and reply ownership evidence by unique buyer, preserving original access and confirmed handoffs");

    const seal = createHash("sha256").update("forward-review-fixture").digest("hex");
    const mkey = createHash("sha256").update("forward-review-source").digest("hex");
    const autoSeal = createHash("sha256").update("forward-auto-review-fixture").digest("hex");
    const autoKey = createHash("sha256").update("forward-auto-review-source").digest("hex");
    await db.inquiryAiDecision.create({ data: {
      userId: owner.id, accountId: box.id, src: "archive", sourceId: clear.incoming.id, mkey, seal, peer: clear.task.peer,
      occurredAt: received, verdict: "not_inquiry", confidence: 0.9, reason: "Synthetic review conflict",
      model: "fixture", promptVersion: "inquiry-triage-v1",
    } });
    await db.inquiryAiDecision.create({ data: {
      userId: owner.id, accountId: box.id, src: "archive", sourceId: auto.incoming.id, mkey: autoKey, seal: autoSeal,
      peer: auto.task.peer, occurredAt: received, verdict: "not_inquiry", confidence: 0.9, reason: "Synthetic review conflict",
      model: "fixture", promptVersion: "inquiry-triage-v1",
    } });
    const ledger = inquiryReviewFile();
    const previousLedger = await readFile(ledger).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    try {
      const conflicts = "/dashboard/operations/inquiry-conflicts";
      const pending = await api(conflicts, managerCookie);
      assert.equal(pending.status, 200);
      assert.match(await pending.text(), /首联依据列为询盘 · AI 判定为非询盘/);
      assert.equal((await api(conflicts, salesCookie)).status, 307);
      const review = "/api/inquiry-reviews";
      const exclusion = { mkey, seal, action: "exclude", note: "Fixture operator confirmed promotion" };
      assert.equal((await api(review, salesCookie, "POST", exclusion)).status, 403);
      assert.match(await (await api(salesTask, salesCookie)).text(), /clear@new-purchase\.invalid/);
      assert.equal((await api(review, managerCookie, "POST", exclusion)).status, 200);
      assert.doesNotMatch(await (await api(salesTask, salesCookie)).text(), /clear@new-purchase\.invalid/);
      assert.equal((await api("/api/followups/first-contact", salesCookie, "POST", { id: String(task.id), action: "accept" })).status, 404);
      assert.equal((await api(review, managerCookie, "POST", { ...exclusion, mkey: autoKey, seal: autoSeal })).status, 200);
      assert.doesNotMatch(await (await api(autoWorkbench, salesCookie)).text(), /Truck plant request automatic-matter/);
      assert.equal((await api("/api/followups/sales-matters", salesCookie, "POST", {
        id: String(automaticMatter.id), revision: 0, command: { type: "accept" },
      })).status, 409);
      assert.ok(await db.salesMatter.findUnique({ where: { id: automaticMatter.id } }));
      assert.match(await (await api(conflicts, managerCookie)).text(), /暂无待人工核对/);
      assert.match(await (await api(conflicts + "?status=reviewed", managerCookie)).text(), /人工确认非询盘/);
      assert.equal((await api("/dashboard/mail/archive?id=" + clear.incoming.id, managerCookie)).status, 200);
      assert.deepEqual(await db.firstContactTask.findUniqueOrThrow({ where: { id: task.id } }), task);
    } finally {
      if (previousLedger) await writeFile(ledger, previousLedger, { mode: 0o600 });
      else await unlink(ledger).catch(error => { if (error.code !== "ENOENT") throw error; });
      await db.inquiryAiDecision.deleteMany({ where: { userId: owner.id, seal: { in: [seal, autoSeal] } } });
    }
    passed("same-original negative triage reaches operator review; manual exclusion removes execution while preserving task and original");

    const rankedCustomer = await formerCustomer("Ranked CRM buyer", clear.task.peer);
    await db.customer.update({ where: { id: rankedCustomer.id }, data: { ownerId: sales.id } });
    const rankedProject = await db.procurementProject.create({ data: {
      customerId: rankedCustomer.id, title: "Ranked purchasing project", createdBy: owner.id,
      locations: [{ country: "Thailand", basis: "Fixture approved plant location" }],
    } });
    const rankedMatter = await db.salesMatter.create({ data: {
      title: "Ranked factory purchase in CRM", summary: "Ranked fixture scope", customerId: rankedCustomer.id,
      assigneeId: sales.id, receivedAt: received, legacyTaskId: clear.task.id, projectId: rankedProject.id,
      actions: { create: { kind: "对客承诺", title: "Ranked drawing commitment", waitFor: "我方", dueAt: now, originalDueAt: now } },
    } });
    const revisedAt = new Date("2024-02-12T16:05:00Z");
    async function buyerAmendment(at) {
      const original = await archive("inbox", {
        accountId: personal.id, userId: sales.id, version: personal.archiveGeneration,
        sender: task.peer, subject: "Re: Updated equipment brief",
        text: "Please revise the drawings and update the capacity specifications for the factory.",
        occurredAt: at, mailboxAt: at, messageId: "<buyer-amendment@example.invalid>",
        recipients: { to: [{ address: personal.email }], inReplyTo: outgoing.messageId },
      });
      eventIds.push((await db.inquiryMailEvent.create({ data: {
        userId: sales.id, accountId: personal.id, generation: personal.archiveGeneration,
        type: "ask", archiveId: original.id, occurredAt: at, peer: task.peer, subject: original.subject,
        reason: "Fixture explicit change request", fingerprint: createHash("sha256").update(String(original.id)).digest("hex"),
      } })).id);
      return original;
    }
    const amendment = await buyerAmendment(revisedAt);
    const duplicate = await buyerAmendment(new Date(+revisedAt + 1_000));
    const individualMatter = `/dashboard?view=workbench&matter=${rankedMatter.id}`;
    const salesTimeline = await (await api(individualMatter, salesCookie)).text();
    assert.match(salesTimeline, /核实对客邮件回复/);
    assert.match(salesTimeline, /待核对：信中提到后续提供报价、方案或图纸/);
    assert.match(salesTimeline, /待核对：客户提出参数、图纸或规格变更/);
    assert.ok(salesTimeline.includes(`/dashboard/mail/archive?id=${amendment.id}`));
    assert.ok(!salesTimeline.includes(`/dashboard/mail/archive?id=${duplicate.id}`));
    const managerTimeline = await (await api(`/dashboard/operations?matter=${rankedMatter.id}`, managerCookie)).text();
    assert.match(managerTimeline, /待核对：客户提出参数、图纸或规格变更/);
    assert.ok(!managerTimeline.includes(`/dashboard/mail/archive?id=${amendment.id}`));
    const businessDay = await (await api("/dashboard?view=inquiries&mode=communication&year=2024&date=2024-02-13", salesCookie)).text();
    assert.match(businessDay, /同一原信的可核对邮件往来/);
    assert.ok(businessDay.includes(`/dashboard/mail/archive?id=${amendment.id}`));
    const untouchedActions = await db.salesMatterAction.findMany({ where: { matterId: rankedMatter.id } });
    assert.equal(untouchedActions.length, 1);
    assert.equal(untouchedActions[0].completedById, null);
    passed("linked reply threads project amendment and unfulfilled promise evidence, deduplicate mirrors and leave existing actions open");
    const matterWrite = "/api/followups/sales-matters";
    assert.equal((await api(matterWrite, salesCookie, "POST", {
      id: String(rankedMatter.id), revision: 0, command: { type: "accept" },
    })).status, 200);
    const acceptedAmendment = {
      id: String(rankedMatter.id), revision: 1, command: {
        type: "confirm_mail_action",
        key: createHash("sha256").update(JSON.stringify([task.peer, amendment.messageId])).digest("hex"),
        title: "Review revised factory capacity", dueAt: "2024-02-14T09:00:00Z",
      },
    };
    assert.equal((await api(matterWrite, colleagueCookie, "POST", acceptedAmendment)).status, 404);
    const race = await Promise.all([
      api(matterWrite, salesCookie, "POST", acceptedAmendment),
      api(matterWrite, salesCookie, "POST", acceptedAmendment),
    ]);
    assert.deepEqual(race.map(response => response.status).sort(), [200, 409]);
    const confirmedActions = await db.salesMatterAction.findMany({ where: { matterId: rankedMatter.id } });
    assert.deepEqual(new Set(confirmedActions.map(action => action.title)),
      new Set(["Ranked drawing commitment", "Review revised factory capacity"]));
    assert.ok(confirmedActions.every(action => action.completedById === null));
    assert.match(await (await api(individualMatter, salesCookie)).text(), /人工确认已登记行动/);
    passed("confirmed amendment creates a separate evidence-linked action once, preserves the original commitment and rejects another salesperson");

    const historicalOriginal = await archive("inbox", {
      sender: clear.task.peer, subject: "Plant enquiry before acquisition", text: "Please quote our new factory line.",
      messageId: "<equity-change-before@example.invalid>", recipients: { to: [{ address: box.email }] },
      occurredAt: new Date("2024-02-02T00:00:00Z"), mailboxAt: new Date("2024-01-31T15:59:00Z"),
    });
    const technicalOriginal = await archive("inbox", {
      sender: "engineering-team@example.invalid", subject: "Updated capacity for the same purchase",
      text: "Please update the capacity in the existing quotation.",
      messageId: "<equity-change-team@example.invalid>", recipients: { to: [{ address: box.email }] },
      occurredAt: received, mailboxAt: received,
    });
    const rankedDb = await openReviewDatabase();
    let seals;
    try {
      seals = new Map((await salesSourceStamps(rankedDb,
        [clear.incoming, conflict.incoming, multiple.incoming, historicalOriginal, technicalOriginal].map(value => String(value.id))))
        .map(value => [value.id, value.seal]));
    } finally {
      await rankedDb.end();
    }
    function rankedEntry(value, buyer, need, buyerKey, needKey) {
      return {
        group: "Verified fixture parent", buyer, need,
        id: String(value.incoming.id), seal: seals.get(String(value.incoming.id)), rank: 15,
        identities: { groupKey: "fixture-parent", buyerKey, needKey, relation: "parent",
          relationshipSource: "https://fixture.invalid/corporate-register" },
      };
    }
    const mainEntry = rankedEntry(clear, "Private reviewer buyer label", "Private reviewer need", "buyer-one", "need-one");
    const otherEntry = rankedEntry(conflict, "Independent fixture company", "Independent purchase", "buyer-two", "need-two");
    const unreviewedEntry = rankedEntry(multiple, "Fixture unresolved buying identity", "Unresolved purchase", "uncertain-buyer", "uncertain-need");
    const teamEntry = rankedEntry({ incoming: technicalOriginal }, "Engineering team of first company", "Same purchase technical update", "engineering-team", "need-one");
    const reviewedCustomerKey = `crm-${rankedCustomer.id}`;
    const historicalEntry = rankedEntry({ incoming: historicalOriginal }, "First company before change", "Historic plant request", reviewedCustomerKey, "historic-need");
    const jointVentureEntry = {
      ...historicalEntry, buyer: "Fixture joint venture buyer", need: "Three components for an unconfirmed scope",
      identities: { groupKey: "fixture-parent", buyerKey: "fixture-joint-venture", relation: "joint_venture",
        relationshipSource: "https://fixture.invalid/joint-venture" },
    };
    const rankedFiles = ["reviewed-global-500.json", "reviewed-national-500.json", "reviewed-ranked-affiliations.json"]
      .map(file => join(localFolder(), "operations", file));
    const snapshots = await Promise.all(rankedFiles.map(file => readFile(file).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    })));
    try {
      await writeFile(rankedFiles[0], JSON.stringify({
        edition: 2026, reviewedOn: "2026-11-25", entries: [
          { ...mainEntry, year: 2026 }, { ...mainEntry, year: 2026, identities: { ...mainEntry.identities, needKey: "duplicate-alias" } },
          { ...otherEntry, year: 2026 }, { ...teamEntry, year: 2026 }, { ...unreviewedEntry, year: 2026 },
          { ...jointVentureEntry, year: 2026 },
          { ...historicalEntry, year: 2025 },
        ],
        ranks: [{ year: 2025, groupKey: "old-parent", group: "Historical fixture parent", rank: 61,
          publishedName: "Historical parent renamed by publisher" }],
      }), { mode: 0o600 });
      await writeFile(rankedFiles[1], JSON.stringify({
        reviewedOn: "2026-11-25", markets: [{
          country: "Fixture country", list: "Fixture annual national 500", edition: 2026, publisher: "Fixture publisher",
          url: "https://fixture.invalid/ranking", industrial: false, entries: [mainEntry],
        }], history: [{
          country: "Fixture country", list: "Fixture annual national 500", edition: 2025, publisher: "Fixture publisher",
          url: "https://fixture.invalid/ranking/2025", industrial: false, entries: [historicalEntry],
          ranks: [{ groupKey: "old-parent", group: "Historical fixture parent", rank: 71 }],
        }],
      }), { mode: 0o600 });
      const membership = { relation: "parent", reviewedOn: "2026-11-25", validFrom: "2024-02-01", validUntil: null };
      await writeFile(rankedFiles[2], JSON.stringify({ version: 1, affiliations: [
        { ...membership, buyerKey: reviewedCustomerKey, unitKey: "buyer-one", groupKey: "old-parent",
          source: "https://fixture.invalid/previous-ownership", validFrom: "2020-01-01", validUntil: "2024-02-01" },
        { ...membership, buyerKey: "buyer-one", unitKey: "buyer-one", groupKey: "fixture-parent",
          source: "https://fixture.invalid/current-ownership" },
        { ...membership, buyerKey: "engineering-team", unitKey: "buyer-one", groupKey: "fixture-parent",
          source: "https://fixture.invalid/engineering-team" },
        { ...membership, buyerKey: "uncertain-buyer", unitKey: "uncertain-buyer", groupKey: "old-parent",
          source: "https://fixture.invalid/disputed-ownership" },
        { ...membership, buyerKey: "uncertain-buyer", unitKey: "uncertain-buyer", groupKey: "fixture-parent",
          source: "https://fixture.invalid/alternate-ownership" },
      ] }), { mode: 0o600 });
      const board = "/dashboard/customers?view=board";
      const opsRanked = await api(board, managerCookie);
      assert.equal(opsRanked.status, 200);
      const opsText = (await opsRanked.text()).replaceAll("<!-- -->", "");
      assert.match(opsText, /2 项需求/);
      assert.match(opsText, /Fixture joint venture buyer/);
      assert.match(opsText, /合资方上榜/);
      assert.match(opsText, /独立采购范围待核/);
      assert.match(opsText, /Independent fixture company/);
      assert.match(opsText, /Private reviewer need/);
      assert.match(opsText, /Ranked drawing commitment/);
      assert.match(opsText, /returnTo=.*rankGroup/);
      assert.match(opsText, /来件当天有多条冲突的集团关系/);
      assert.match(opsText, /榜单来件待核（2 条）/);
      assert.doesNotMatch(opsText, /Same purchase technical update/);
      const samePurchaseProofs = [clear.incoming.id, technicalOriginal.id].map(id => `/dashboard/mail/archive?id=${id}&amp;returnTo=`);
      for (const href of samePurchaseProofs) assert.equal(opsText.split(href).length, 2);
      const teamRanked = await api(board, salesCookie);
      assert.equal(teamRanked.status, 200);
      const teamText = await teamRanked.text();
      assert.match(teamText, /Ranked factory purchase in CRM/);
      assert.match(teamText, /Ranked drawing commitment/);
      assert.doesNotMatch(teamText, /Private reviewer need|Private reviewer buyer label|Independent fixture company|Fixture unresolved buying identity/);
      assert.doesNotMatch(teamText, /Fixture joint venture buyer|Three components for an unconfirmed scope/);
      for (const href of samePurchaseProofs) assert.ok(!teamText.includes(href));
      const historical = await (await api(board + "&rankGroup=2025%2Fold-parent", managerCookie)).text();
      assert.match(historical, /Historical fixture parent询盘明细/);
      assert.match(historical, /https:\/\/fixture\.invalid\/previous-ownership/);
      assert.match(historical, /Historic plant request/);
      assert.match(historical, /Historical parent renamed by publisher/);
      const reviewedCustomerPath = `/dashboard/customers/${rankedCustomer.id}?`;
      const reviewedCustomerReturn = board + "&rankMode=world&rankGroup=2025%2Fold-parent#ranked-inquiries";
      const reviewedCustomerLink = `${reviewedCustomerPath}${new URLSearchParams({ returnTo: reviewedCustomerReturn })}`;
      assert.ok(historical.includes(`href="${reviewedCustomerLink}"`));
      assert.doesNotMatch(historical, /打开采购事项/);
      const reviewedCustomer = await api(reviewedCustomerLink, managerCookie);
      assert.equal(reviewedCustomer.status, 200);
      assert.match(await reviewedCustomer.text(), /返回上榜企业询盘/);
      const duplicate = await formerCustomer("Conflicting historical customer", clear.task.peer);
      try {
        const ambiguous = await (await api(board + "&rankGroup=2025%2Fold-parent", managerCookie)).text();
        assert.match(ambiguous, /Historic plant request/);
        assert.ok(!ambiguous.includes(`href="${reviewedCustomerLink}"`));
      } finally {
        await db.customer.update({ where: { id: duplicate.id }, data: { deletedAt: new Date() } });
      }
      const national = await (await api(board + "&rankMode=national&rankMarket=" +
        encodeURIComponent("Fixture country/2025/Fixture annual national 500"), managerCookie)).text();
      assert.match(national, /Fixture publisher/);
      assert.match(national, /https:\/\/fixture\.invalid\/ranking\/2025/);
      const matterPage = `/dashboard?view=workbench&matter=${rankedMatter.id}&returnTo=${encodeURIComponent(board + "&rankMode=world&rankGroup=2026%2Ffixture-parent#ranked-inquiries")}`;
      assert.match(await (await api(matterPage, salesCookie)).text(), /返回上榜企业询盘/);

      const map = "/dashboard/customers/project-markets?country=TH&map=globe&q=Ranked";
      const amendmentDay = "/dashboard?view=inquiries&year=2024&date=2024-02-13";
      const dueDay = "/dashboard?view=inquiries&year=2024&date=2024-02-12";
      for (const cookie of [managerCookie, salesCookie]) {
        const mapHtml = (await (await api(map, cookie)).text()).replaceAll("<!-- -->", "");
        assert.match(mapHtml, /Ranked purchasing project/);
        assert.match(mapHtml, /0 项待核对响应/);
        assert.match(mapHtml, /Ranked drawing commitment/);
        const report = await (await api(amendmentDay, cookie)).text();
        assert.match(report, /采购沟通动态/);
        assert.match(report, /Ranked factory purchase in CRM/);
        assert.match(report, /Ranked purchasing project/);
        assert.equal(report.includes(`/dashboard/mail/archive?id=${amendment.id}`), cookie === salesCookie);
        const dueReport = await (await api(dueDay, cookie)).text();
        assert.match(dueReport, /采购到期事项/);
        assert.match(dueReport, /Ranked drawing commitment/);
        assert.match(dueReport, /%23inquiry-briefing/);
      }
      const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-background-networking"] });
      try {
        for (const [cookie, width] of [[managerCookie, 1440], [salesCookie, 390]]) {
          const session = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
          const separator = cookie.indexOf("=");
          await session.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }]);
          const page = await session.newPage();
          await page.goto(origin + map);
          await page.getByRole("link", { name: "平面地图" }).click();
          await page.waitForURL(url => url.searchParams.get("country") === "TH" && !url.searchParams.has("map"));
          await page.getByRole("link", { name: "地球仪" }).click();
          await page.waitForURL(url => url.searchParams.get("map") === "globe");
          await page.getByRole("link", { name: "Ranked purchasing project", exact: true }).click();
          await page.waitForURL(url => url.searchParams.get("matter") === String(rankedMatter.id));
          await page.getByRole("link", { name: "返回项目落地国家" }).click();
          await page.waitForURL(url => url.searchParams.get("country") === "TH" &&
            url.searchParams.get("map") === "globe" && url.searchParams.get("q") === "Ranked");

          await page.goto(origin + board + "&rankMode=world&rankGroup=2026%2Ffixture-parent#ranked-inquiries");
          await page.locator(`#ranked-inquiries a[href*="matter=${rankedMatter.id}&"]`).click();
          await page.getByRole("link", { name: "返回上榜企业询盘" }).click();
          await page.waitForURL(url => url.searchParams.get("rankGroup") === "2026/fixture-parent" &&
            url.hash === "#ranked-inquiries");

          await page.goto(origin + amendmentDay + "&mode=communication");
          const businessDetail = page.locator("#business-calendar-detail");
          await businessDetail.getByRole("link", { name: "打开采购事项" }).waitFor();
          const correspondence = businessDetail.locator(`a[href*="id=${amendment.id}&"]`);
          if (cookie === salesCookie) {
            await correspondence.click();
            await page.getByRole("heading", { name: "Re: Updated equipment brief" }).waitFor();
            await page.getByRole("link", { name: /返回来源/ }).click();
          } else {
            assert.equal(await correspondence.count(), 0);
            await businessDetail.getByRole("link", { name: "打开采购事项" }).click();
            await page.getByRole("link", { name: "返回询盘日历" }).click();
          }
          await page.waitForURL(url => url.searchParams.get("mode") === "communication" &&
            url.searchParams.get("year") === "2024" && url.searchParams.get("date") === "2024-02-13");
          await businessDetail.getByText("Ranked factory purchase in CRM", { exact: false }).waitFor();
          await session.close();
        }
      } finally {
        await browser.close();
      }
      passed("both roles navigate from project map, ranking and calendar back to their original filters, with original mail access limited to the permitted role");
      const correction = await api("/api/followups/sales-matters", managerCookie, "POST", {
        id: String(rankedMatter.id), revision: 2, command: {
          type: "correct_customer", previousCustomerId: String(rankedCustomer.id), customerId: String(conflictingCustomer.id),
          reason: "Fixture confirmed actual procuring company", basis: "Fixture corrected and authorized evidence",
        },
      });
      assert.equal(correction.status, 200);
      assert.doesNotMatch(await (await api(map, managerCookie)).text(), /Ranked purchasing project/);
      const correctedReport = await (await api(amendmentDay, managerCookie)).text();
      assert.match(correctedReport, /Former customer forwarded/);
      assert.doesNotMatch(correctedReport, /Ranked purchasing project/);
      assert.doesNotMatch(await (await api(board, salesCookie)).text(), /Ranked factory purchase in CRM/);
      assert.equal((await api(`/dashboard/mail/archive?id=${amendment.id}`, salesCookie)).status, 200);
      passed("one purchase stays consistent across the map, ranked inquiries, communication calendar and role reports after customer correction");
    } finally {
      await Promise.all(rankedFiles.map((file, index) => snapshots[index]
        ? writeFile(file, snapshots[index], { mode: 0o600 }) : unlink(file).catch(error => {
          if (error.code !== "ENOENT") throw error;
        })));
    }
    passed("ranked inquiry editions retain historical views, deduplicate verified identities, and share current commitments without exposing an operator original to sales");

    const cases = [
      { name: "archive", body: "Project site country: Thailand\n\n-----Original Message-----\nProject country: Canada",
        country: "泰国", basis: "正文" },
      { name: "attachment", live: true, body: "Company country: Canada",
        attachments: [{ name: "fixture.txt", mime: "text/plain", status: "preview", preview: "项目落地国家：越南" }],
        country: "越南", basis: "附件 1" },
      { name: "conflict", live: true, body: "Project country: Thailand",
        attachments: [{ name: "fixture.txt", mime: "text/plain", status: "preview", preview: "Project country: Vietnam" }],
        needsReview: true },
      { name: "quoted", body: "Company country: France\n\nBest regards\nInstallation country: France" },
      { name: "reply", live: true, body: "Project country: Canada", reply: true },
      { name: "manual", body: "Project country: Thailand", manual: [{ country: "Malaysia", basis: "Fixture site inspection" }] },
    ];
    const matterApi = "/api/followups/sales-matters";
    const submitProject = (cookie, matter, revision, command) =>
      api(matterApi, cookie, "POST", { id: String(matter.id), revision, command });
    let conflictingProject;
    let existingProject;
    const openMatter = (cookie, id) => api((cookie === managerCookie ? "/dashboard/operations?" : "/dashboard?view=workbench&") +
      `matter=${id}`, cookie).then(response => response.text());
    for (const scenario of cases) {
      const { task, incoming } = await seed(`country-${scenario.name}`, same, { assignee: sales.id, ...scenario });
      const matter = await db.salesMatter.create({ data: {
        title: `Country fixture ${scenario.name}`, summary: "Fixture line installation",
        receivedAt: received, legacyTaskId: task.id, contactEmail: task.peer, assigneeId: sales.id, customerId: autoCustomer.id,
      } });
      const title = `Country evidence ${scenario.name}`;
      const input = { type: "project_create", title, basis: "One verified fixture factory", locations: scenario.manual ?? [] };
      assert.equal((await submitProject(salesCookie, matter, 0, input)).status, 200, scenario.name);
      const project = await db.procurementProject.findFirstOrThrow({ where: { title, customerId: autoCustomer.id } });
      assert.deepEqual(project.locations, scenario.manual ?? [], scenario.name);
      const detail = (await openMatter(managerCookie, matter.id)).replaceAll("<!-- -->", "");
      if (scenario.country) assert.ok(detail.includes(`${scenario.country} · 落地依据 采购原信${scenario.basis}明确注明落地国家`), scenario.name);
      else if (scenario.manual) assert.ok(detail.includes(scenario.manual[0].basis), scenario.name);
      else assert.ok(detail.includes("项目落地国家或地区</dt><dd>待核实"), scenario.name);
      if (scenario.needsReview) {
        assert.ok(detail.includes("已关联的邮件含有冲突或不明确的落地国家。"));
        conflictingProject = { project, matter };
      }
      if (scenario.name === "quoted") existingProject = { project, matter, incoming, task };
    }
    const { project: unsettledProject, matter: unsettledMatter } = conflictingProject;
    const filtered = "/dashboard/customers/project-markets?q=Country%20evidence%20conflict&country=";
    const linkedProjectTitle = ">Country evidence conflict</a>";
    assert.ok((await (await api(filtered + "unknown", salesCookie)).text()).includes(linkedProjectTitle));
    const revision = createHash("sha256").update(JSON.stringify([unsettledProject.locations, unsettledProject.locationsReviewedAt])).digest("hex");
    const correction = { type: "project_locations", projectId: String(unsettledProject.id), version: revision,
      countries: ["Malaysia"], basis: "Fixture buyer verified revised installation site" };
    assert.equal((await submitProject(salesCookie, unsettledMatter, 1, correction)).status, 403);
    const otherMatter = await db.salesMatter.create({ data: {
      title: "Same factory, other module", summary: "Fixture module installation", receivedAt: received,
      assigneeId: sales.id, customerId: autoCustomer.id, projectId: unsettledProject.id,
    } });
    const countryBrowser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-background-networking"] });
    try {
      const session = await countryBrowser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
      const separator = managerCookie.indexOf("=");
      await session.addCookies([{ name: managerCookie.slice(0, separator), value: managerCookie.slice(separator + 1), url: origin }]);
      const page = await session.newPage();
      await page.goto(`${origin}/dashboard/operations?matter=${unsettledMatter.id}`);
      await page.getByRole("button", { name: "核实项目落地国家" }).click();
      await page.locator('input[name="projectCountries"]').fill("Malaysia");
      await page.getByLabel("落地依据").fill(correction.basis);
      const updated = page.waitForResponse(response => response.url().endsWith(matterApi) && response.request().method() === "POST");
      await page.getByRole("button", { name: "确认保存", exact: true }).click();
      assert.equal((await updated).status(), 200);
      await page.getByText(`马来西亚 · 落地依据 ${correction.basis}`).waitFor();
    } finally {
      await countryBrowser.close();
    }
    assert.equal((await submitProject(managerCookie, otherMatter, 0, { ...correction, countries: ["Canada"] })).status, 409);
    for (const cookie of [managerCookie, salesCookie]) {
      assert.ok(!(await (await api(filtered + "unknown", cookie)).text()).includes(linkedProjectTitle));
      assert.ok((await (await api(filtered + "MY", cookie)).text()).includes(linkedProjectTitle));
      const html = await openMatter(cookie, unsettledMatter.id);
      assert.match(html, /Fixture buyer verified revised installation site/);
      assert.doesNotMatch(html, /fixture\.txt/);
    }
    passed("explicit buyer project countries fill from the scoped original or complete text attachment, with conflicts reviewable and shared map corrections protected");

    const { project: livingProject, matter: livingMatter, incoming: root, task: livingTask } = existingProject;
    const mapForLiving = "/dashboard/customers/project-markets?q=Country%20evidence%20quoted&country=";
    const livingLink = ">Country evidence quoted</a>";
    const mapContains = async (cookie, country) => (await (await api(mapForLiving + country, cookie)).text()).includes(livingLink);
    assert.equal(await mapContains(salesCookie, "unknown"), true);
    const privateSibling = await db.salesMatter.create({ data: {
      title: "Same plant module shared with operations", summary: "Fixture linked factory module", receivedAt: received,
      assigneeId: owner.id, customerId: autoCustomer.id, projectId: livingProject.id,
    } });
    const salesStatement = await sendReply("Re: Fixture sales draft", livingTask.peer, sent, root);
    await db.mailFolderMessage.update({ where: { id: salesStatement.id }, data: { text: "Project country: Brazil" } });
    assert.equal(await mapContains(salesCookie, "unknown"), true);
    async function countryReply(name, body, parent, at, options = {}) {
      const note = await archive("inbox", {
        accountId: personal.id, userId: sales.id, version: options.version ?? personal.archiveGeneration,
        sender: livingTask.peer, subject: `Re: Fixture country ${name}`, text: body,
        occurredAt: at, mailboxAt: at, messageId: `<country-note-${name}@example.invalid>`,
        recipients: { to: [{ address: personal.email }], inReplyTo: parent },
        attachmentDetails: options.attachments,
      });
      eventIds.push((await db.inquiryMailEvent.create({ data: {
        userId: sales.id, accountId: personal.id, generation: note.version, type: "ask", archiveId: note.id,
        occurredAt: at, peer: livingTask.peer, subject: note.subject, reason: "Fixture country statement",
        fingerprint: createHash("sha256").update(String(note.id)).digest("hex"),
      } })).id);
      return note;
    }
    await countryReply("other-thread", "Project country: Brazil", "<other-project@example.invalid>", sent);
    await countryReply("stale-binding", "Project country: Brazil", root.messageId, sent, { version: personal.archiveGeneration + 1 });
    const buyerSite = await countryReply("location", "Only the current installation site is in the attached request.", salesStatement.messageId,
      new Date(+sent + 3000), {
        attachments: [{ name: "site-note.txt", mime: "text/plain", status: "preview", preview: "Project site country: Vietnam" }],
      });
    for (const cookie of [managerCookie, salesCookie]) {
      assert.equal(await mapContains(cookie, "VN"), true);
      assert.equal(await mapContains(cookie, "BR"), false);
      const page = (await openMatter(cookie, cookie === managerCookie ? privateSibling.id : livingMatter.id)).replaceAll("<!-- -->", "");
      assert.ok(page.includes("越南 · 落地依据 客户后续来信附件 1明确注明落地国家"));
      assert.equal(page.includes(`/dashboard/mail/archive?id=${buyerSite.id}`), cookie === salesCookie);
    }
    const competingTask = await db.firstContactTask.create({ data: {
      sourceUserId: owner.id, groupKey: "forward-fixture/competing-country-root", anchorId: livingTask.anchorId,
      peer: livingTask.peer, lane: box.email, basis: "运营公共收件", assigneeId: sales.id,
    } });
    taskIds.push(competingTask.id);
    const competingProject = await db.procurementProject.create({ data: {
      customerId: autoCustomer.id, title: "Other factory competing for one mail anchor", locations: [], createdBy: owner.id,
    } });
    const competingMatter = await db.salesMatter.create({ data: {
      title: "Competing factory purchase", summary: "Fixture conflicting project link", receivedAt: received, assigneeId: sales.id,
      customerId: autoCustomer.id, projectId: competingProject.id, legacyTaskId: competingTask.id, contactEmail: livingTask.peer,
    } });
    for (const cookie of [managerCookie, salesCookie]) {
      assert.equal(await mapContains(cookie, "unknown"), true);
      assert.equal(await mapContains(cookie, "VN"), false);
      assert.ok((await openMatter(cookie, competingMatter.id)).replaceAll("<!-- -->", "")
        .includes("项目落地国家或地区</dt><dd>待核实"));
    }
    await db.salesMatter.delete({ where: { id: competingMatter.id } });
    await db.procurementProject.delete({ where: { id: competingProject.id } });
    assert.equal(await mapContains(salesCookie, "VN"), true);
    const conflictingReply = await countryReply("changed", "Project country: Malaysia", buyerSite.messageId, new Date(+sent + 5_000));
    for (const cookie of [managerCookie, salesCookie]) {
      assert.equal(await mapContains(cookie, "unknown"), true);
      assert.equal(await mapContains(cookie, "VN"), false);
      const page = await openMatter(cookie, livingMatter.id);
      assert.ok(page.includes("已关联的邮件含有冲突或不明确的落地国家"));
      assert.equal(page.includes(`/dashboard/mail/archive?id=${conflictingReply.id}`), cookie === salesCookie);
    }
    const version = createHash("sha256").update(JSON.stringify([livingProject.locations, livingProject.locationsReviewedAt])).digest("hex");
    assert.equal((await submitProject(managerCookie, livingMatter, 1, { type: "project_locations", projectId: String(livingProject.id),
      version, countries: ["Vietnam"], basis: "Fixture buyer verified final country directly" })).status, 200);
    assert.equal(await mapContains(salesCookie, "VN"), true);
    assert.equal(await mapContains(managerCookie, "unknown"), false);
    const revised = await db.procurementProject.findUniqueOrThrow({ where: { id: livingProject.id } });
    const laterAt = new Date(Math.max(Date.now(), +revised.locationsReviewedAt + 1));
    await countryReply("later-disagreement", "Project country: Canada", conflictingReply.messageId, laterAt);
    assert.equal(await mapContains(salesCookie, "unknown"), true);
    assert.deepEqual((await db.procurementProject.findUniqueOrThrow({ where: { id: livingProject.id } })).locations,
      [{ country: "越南", basis: "Fixture buyer verified final country directly" }]);
    passed("later buyer mail and attachments update existing project locations across sibling matters and both roles, with conflicts scoped and reopened after new evidence");

    const deliveryRoot = await seed("delivery-evidence", same, { assignee: sales.id });
    const deliveryMatter = await db.salesMatter.create({ data: {
      title: "Fixture press shop delivery evidence", summary: "Separate drawings, quote and revisions",
      customerId: autoCustomer.id, projectId: livingProject.id, assigneeId: sales.id, receivedAt: received, acceptedAt: received,
      legacyTaskId: deliveryRoot.task.id, contactEmail: deliveryRoot.task.peer,
    } });
    const quoteDue = new Date("2024-02-14T07:00:00Z");
    async function deliveryMessage(label, text, filename, at, recipients = {
      to: [{ address: deliveryRoot.task.peer }], cc: [], bccCount: 0,
    }) {
      const row = await archive("sent", {
        accountId: personal.id, userId: sales.id, version: personal.archiveGeneration, sender: personal.email,
        subject: `Re: Fixture sent document ${label}`, text, occurredAt: at, mailboxAt: at,
        recipients: { ...recipients, inReplyTo: deliveryRoot.incoming.messageId },
        messageId: `<sent-document-${label}@example.invalid>`, attachmentCount: 1,
        attachmentDetails: [{ name: filename, mime: "application/pdf", status: "not_fetched" }],
      });
      eventIds.push((await db.inquiryMailEvent.create({ data: {
        userId: sales.id, accountId: personal.id, generation: personal.archiveGeneration, type: "out",
        archiveId: row.id, occurredAt: at, peer: deliveryRoot.task.peer, subject: row.subject,
        reason: "Fixture verified thread", fingerprint: createHash("sha256").update(String(row.id)).digest("hex"),
      } })).id);
      const mailKey = createHash("sha256").update(JSON.stringify([personal.email, row.messageId])).digest("hex");
      return { ...row, mailKey,
        documentKey: createHash("sha256").update(JSON.stringify([mailKey, filename, "application/pdf"])).digest("hex") };
    }
    const sentOffset = milliseconds => new Date(+sent + milliseconds);
    const promised = await deliveryMessage("promise", "We will send the drawings tomorrow.", "Press Drawing Future.pdf", sentOffset(1000));
    const quoted = await deliveryMessage("quoted", "Thanks for your note.\n\n-----Original Message-----\nPlease find attached our quotation.",
      "Press Quote Historical.pdf", sentOffset(2000));
    const forwardedInternally = await deliveryMessage("internal", "Please find attached the drawings.", "Press Drawing Internal.pdf", sentOffset(3000),
      { to: [{ address: box.email }], cc: [], bccCount: 0 });
    const hiddenRecipient = await deliveryMessage("bcc", "Please find attached the drawings.", "Press Drawing BCC.pdf", sentOffset(4000),
      { to: [{ address: deliveryRoot.task.peer }], cc: [], bccCount: 1 });
    const firstFileName = "Press Drawing Rev 1.pdf";
    const secondFileName = "Press Drawing Rev 2.pdf";
    const delivered = await deliveryMessage("rev-one", "Please find attached the drawings.", firstFileName, sentOffset(5000));
    const revisedDelivery = await deliveryMessage("rev-two", "随信附上修改后的图纸。", secondFileName, sentOffset(8000));
    const opening = { type: "confirm_mail_action", key: promised.mailKey, title: "Provide press drawing", dueAt: quoteDue.toISOString() };
    assert.equal((await submitProject(salesCookie, deliveryMatter, 0, opening)).status, 200);
    const originalDrawing = await db.salesMatterAction.findFirstOrThrow({ where: { matterId: deliveryMatter.id, title: opening.title } });
    assert.equal(+originalDrawing.openedAt, +promised.mailboxAt);
    async function addCommitment(title, openedAt) {
      return db.salesMatterAction.create({ data: {
        matterId: deliveryMatter.id, kind: "对客承诺", title, waitFor: "我方", dueAt: quoteDue, originalDueAt: quoteDue, openedAt,
      } });
    }
    const separateQuote = await addCommitment("Send revised press quotation", sentOffset(300));
    const anotherDrawing = await addCommitment("Send independent fixture drawing", sentOffset(400));
    const laterDrawing = await addCommitment("Send customer revised press drawing Rev 2", sentOffset(6000));
    const otherRevision = await addCommitment("Send press drawing Rev 9", sentOffset(500));
    const confirmFile = (file, action) => ({ type: "confirm_mail_delivery", key: file.documentKey, actionId: String(action.id) });
    for (const invalid of [promised, quoted, forwardedInternally, hiddenRecipient]) {
      assert.equal((await submitProject(salesCookie, deliveryMatter, 1, confirmFile(invalid, originalDrawing))).status, 404);
    }
    assert.equal((await submitProject(managerCookie, deliveryMatter, 1, confirmFile(delivered, originalDrawing))).status, 403);
    assert.equal((await submitProject(colleagueCookie, deliveryMatter, 1, confirmFile(delivered, originalDrawing))).status, 404);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 1, confirmFile(delivered, separateQuote))).status, 409);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 1, confirmFile(delivered, laterDrawing))).status, 409);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 1, confirmFile(delivered, otherRevision))).status, 409);
    const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-background-networking"] });
    try {
      const session = await browser.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: "block" });
      const separator = salesCookie.indexOf("=");
      await session.addCookies([{ name: salesCookie.slice(0, separator), value: salesCookie.slice(separator + 1), url: origin }]);
      const page = await session.newPage();
      await page.goto(`${origin}/dashboard?view=workbench&matter=${deliveryMatter.id}`);
      const proof = page.getByRole("link", { name: firstFileName, exact: true });
      await proof.click();
      await page.getByRole("heading", { name: delivered.subject, exact: true }).waitFor();
      await page.getByRole("link", { name: /返回来源/ }).click();
      const fileRow = page.getByRole("link", { name: firstFileName, exact: true }).locator("xpath=..");
      await fileRow.getByText("核实此文件完成的承诺", { exact: true }).click();
      const choices = fileRow.getByLabel("本文件对应的承诺");
      assert.doesNotMatch(await choices.innerText(), /Send customer revised press drawing|Send revised press quotation|Send press drawing Rev 9/);
      await choices.selectOption(String(originalDrawing.id));
      const updated = page.waitForResponse(response => response.url().endsWith(matterApi) && response.request().method() === "POST");
      await fileRow.getByRole("button", { name: "确认完成所选承诺" }).click();
      assert.equal((await updated).status(), 200);
      await page.locator('[data-action="Provide press drawing"]').getByText("已完成 · 已核实发件", { exact: true }).waitFor();
    } finally {
      await browser.close();
    }
    assert.equal((await submitProject(salesCookie, deliveryMatter, 2, confirmFile(delivered, anotherDrawing))).status, 409);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 2, confirmFile(revisedDelivery, laterDrawing))).status, 200);
    const completions = await db.salesMatterAction.findMany({ where: { matterId: deliveryMatter.id },
      include: { completedBy: true }, orderBy: { id: "asc" } });
    assert.deepEqual(completions.filter(action => action.completedBy).map(action => ({
      action: action.id, file: action.completedBy.deliveryFile, occurredAt: +action.completedBy.occurredAt,
    })), [
      { action: originalDrawing.id, file: firstFileName, occurredAt: +delivered.mailboxAt },
      { action: laterDrawing.id, file: secondFileName, occurredAt: +revisedDelivery.mailboxAt },
    ]);
    for (const cookie of [salesCookie, managerCookie]) {
      const panel = await openMatter(cookie, deliveryMatter.id);
      assert.ok(panel.includes("已完成 · 已核实发件"));
      assert.equal(panel.includes(secondFileName), cookie === salesCookie);
      assert.equal(panel.includes("Press Quote Historical.pdf"), false);
      assert.equal(panel.includes("Press Drawing Internal.pdf"), false);
      assert.equal(panel.includes("Press Drawing Future.pdf"), false);
      const due = await (await api("/dashboard?view=inquiries&mode=due&date=2024-02-14&year=2024", cookie)).text();
      assert.ok(due.includes("已完成 · 已核实发件"));
      assert.ok(due.includes("Send revised press quotation"));
    }
    passed("verified sent document versions close only selected compatible commitments, retain older evidence and preserve the roles' original-mail boundary");

    async function customerDocumentReply(label, text, parent, options = {}) {
      const at = sentOffset(options.offset ?? 12000);
      const row = await archive("inbox", {
        accountId: personal.id, userId: sales.id, version: personal.archiveGeneration,
        sender: options.sender ?? deliveryRoot.task.peer, subject: `${options.prefix ?? "Re"}: Fixture delivery feedback ${label}`,
        text, occurredAt: at, mailboxAt: at, messageId: `<buyer-document-${label}@example.invalid>`,
        recipients: { to: [{ address: personal.email }], cc: [], bccCount: 0, inReplyTo: parent.messageId },
      });
      eventIds.push((await db.inquiryMailEvent.create({ data: {
        userId: sales.id, accountId: personal.id, generation: personal.archiveGeneration, type: "in",
        archiveId: row.id, occurredAt: at, peer: deliveryRoot.task.peer, subject: row.subject,
        reason: "Fixture buyer document feedback", fingerprint: createHash("sha256").update(String(row.id)).digest("hex"),
      } })).id);
      return { ...row, evidenceKey: createHash("sha256").update(JSON.stringify([row.sender, row.messageId])).digest("hex") };
    }
    const buyerReceipt = await customerDocumentReply("receipt", "Thanks, we received the drawings Rev 2.", revisedDelivery);
    const request = await customerDocumentReply("resend", "We haven't received the drawings Rev 1. Please resend.", delivered, { offset: 14000 });
    const wrongVersion = await customerDocumentReply("wrong-version", "We received the drawings Rev 2.", delivered);
    const unverifiedSent = await customerDocumentReply("unverified-out", "We received the drawings.", hiddenRecipient);
    const unrelatedRoot = await customerDocumentReply("unrelated", "图纸已收到。", deliveryRoot.incoming);
    const forwardedReceipt = await customerDocumentReply("forwarded", "We received the drawings.", revisedDelivery, { prefix: "Fwd" });
    const internalReceipt = await customerDocumentReply("internal", "We received the drawings.", revisedDelivery, { sender: box.email });
    const quotedReceipt = await customerDocumentReply("quoted", "Thank you.\n-----Original Message-----\nWe received the drawings.", revisedDelivery);
    const confirmFeedback = (mail, dueAt) => ({ type: "confirm_mail_feedback", key: mail.evidenceKey, ...(dueAt && { dueAt }) });
    for (const mail of [wrongVersion, unverifiedSent, unrelatedRoot, forwardedReceipt, internalReceipt, quotedReceipt]) {
      assert.equal((await submitProject(salesCookie, deliveryMatter, 3, confirmFeedback(mail))).status, 404);
    }
    assert.equal((await submitProject(managerCookie, deliveryMatter, 3, confirmFeedback(buyerReceipt))).status, 403);
    assert.equal((await submitProject(colleagueCookie, deliveryMatter, 3, confirmFeedback(buyerReceipt))).status, 404);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 3, confirmFeedback(request))).status, 400);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 3, confirmFeedback(buyerReceipt, quoteDue.toISOString()))).status, 400);
    const receiptBrowser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-background-networking"] });
    try {
      const session = await receiptBrowser.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: "block" });
      const separator = salesCookie.indexOf("=");
      await session.addCookies([{ name: salesCookie.slice(0, separator), value: salesCookie.slice(separator + 1), url: origin }]);
      const page = await session.newPage();
      await page.goto(`${origin}/dashboard?view=workbench&matter=${deliveryMatter.id}`);
      const receiptRow = page.getByText("待核对客户收讫", { exact: true }).locator("xpath=../..");
      await receiptRow.getByRole("link", { name: "查看往来原件" }).click();
      await page.getByRole("heading", { name: buyerReceipt.subject }).waitFor();
      await page.getByRole("link", { name: /返回来源/ }).click();
      await receiptRow.getByText("待核对客户收讫", { exact: true }).click();
      const updated = page.waitForResponse(response => response.url().endsWith(matterApi) && response.request().method() === "POST");
      await receiptRow.getByRole("button", { name: "核实客户收讫" }).click();
      assert.equal((await updated).status(), 200);
      await page.locator('[data-action="Send customer revised press drawing Rev 2"]').getByText(/客户明确收讫/).waitFor();
    } finally {
      await receiptBrowser.close();
    }
    const resendDue = new Date("2024-02-15T07:00:00Z").toISOString();
    const resend = confirmFeedback(request, resendDue);
    const races = await Promise.all([submitProject(salesCookie, deliveryMatter, 4, resend), submitProject(salesCookie, deliveryMatter, 4, resend)]);
    assert.deepEqual(races.map(response => response.status).sort(), [200, 409]);
    assert.equal((await submitProject(salesCookie, deliveryMatter, 5, resend)).status, 409);
    const feedbacks = await db.salesMatterActivity.findMany({ where: { matterId: deliveryMatter.id, mailFeedbackKey: { not: null } },
      orderBy: { occurredAt: "asc" } });
    assert.deepEqual(feedbacks.map(activity => [activity.kind, activity.mailFeedbackKey, activity.feedbackDeliveryKey]), [
      ["confirm_mail_receipt", buyerReceipt.evidenceKey, revisedDelivery.documentKey],
      ["confirm_mail_resend", request.evidenceKey, delivered.documentKey],
    ]);
    const actions = await db.salesMatterAction.findMany({ where: { matterId: deliveryMatter.id }, orderBy: { id: "asc" } });
    assert.deepEqual(actions.slice(0, completions.length).map(action => action.completedById), completions.map(action => action.completedById));
    assert.equal(actions.length, completions.length + 1);
    const resendAction = actions.at(-1);
    assert.equal(resendAction.title, "重发图纸 · 版本 1");
    assert.equal(resendAction.completedById, null);
    assert.equal(resendAction.dueAt.toISOString(), resendDue);
    for (const cookie of [salesCookie, managerCookie]) {
      const panel = await openMatter(cookie, deliveryMatter.id);
      assert.match(panel, /客户明确收讫/);
      assert.match(panel, /客户反馈需重发/);
      assert.equal(panel.includes(secondFileName), cookie === salesCookie);
      const customerPage = await (await api(`/dashboard/customers/${autoCustomer.id}?matter=${deliveryMatter.id}`, cookie)).text();
      assert.match(customerPage, /客户明确收讫/);
      const communication = await (await api("/dashboard?view=inquiries&mode=communication&date=2024-02-12&year=2024", cookie)).text();
      assert.match(communication, /客户明确收讫/);
      assert.match(communication, /客户反馈需重发/);
      assert.equal(communication.includes(`/dashboard/mail/archive?id=${buyerReceipt.id}`), cookie === salesCookie);
      const report = await (await api("/dashboard?view=inquiries&date=2024-02-12", cookie)).text();
      assert.match(report, /客户明确收讫/);
      const due = await (await api("/dashboard?view=inquiries&mode=due&date=2024-02-15&year=2024", cookie)).text();
      assert.match(due, /重发图纸 · 版本 1/);
    }
    passed("verified buyer receipts and resend requests update both roles without closing other actions, disclosing private originals, or duplicating the resend");
    const relay = newBuyer.forward;
    const relayTask = "/dashboard/followups/first-contact?task=" + newBuyer.task.id;
    const relayOperator = "/dashboard/operations?matter=" + pending.id;
    const personalBox = { accountId: personal.id, userId: sales.id, version: personal.archiveGeneration };
    const deliveredForward = await archive("inbox", {
      ...personalBox, sender: relay.sender, subject: relay.subject, text: relay.text,
      occurredAt: relay.occurredAt, mailboxAt: relay.mailboxAt, recipients: relay.recipients, messageId: relay.messageId,
    });
    const replySubject = "Re: " + relay.subject;
    await sendReply(replySubject, box.email, new Date(+sent + 12000), deliveredForward);
    await archive("sent", {
      ...personalBox, sender: sales.email, subject: replySubject, text: "Internal note",
      occurredAt: new Date(+sent + 15000), messageId: "<cc-buyer@example.invalid>",
      recipients: { to: [{ address: box.email }], cc: [{ address: newBuyer.task.peer }], inReplyTo: relay.messageId },
    });
    const relayView = async (path, cookie) => {
      const response = await api(path, cookie);
      assert.equal(response.status, 200);
      return DomUtils.textContent(parseDocument(await response.text())).replace(/\s+/g, " ");
    };
    assert.doesNotMatch(await relayView(buyerWork, salesCookie), /核实对客邮件回复/);
    const attempt = await sendReply(replySubject, newBuyer.task.peer, new Date(+sent + 20000), deliveredForward);
    await archive("inbox", {
      ...personalBox, sender: "postmaster@new-purchase.invalid", subject: "Undeliverable: " + replySubject,
      text: "Delivery failed for the test mailbox:\n<" + newBuyer.task.peer + ">",
      occurredAt: new Date(+sent + 21000), messageId: "<failure-notice@example.invalid>",
      recipients: { to: [primary], inReplyTo: attempt.messageId },
    });
    for (const [route, cookie] of [[buyerWork, salesCookie], [relayOperator, managerCookie], [relayTask, salesCookie]]) {
      const html = await relayView(route, cookie);
      assert.match(html, /对客发件已退回/);
      assert.doesNotMatch(html, /核实对客邮件回复/);
    }
    const customerReply = await sendReply(replySubject, newBuyer.task.peer, new Date(+sent + 30000), deliveredForward);
    for (const [route, cookie] of [[buyerWork, salesCookie], [relayOperator, managerCookie], [relayTask, salesCookie]]) {
      const html = await relayView(route, cookie);
      assert.match(html, /核实对客邮件回复/);
      if (route !== relayTask) assert.match(html, /运营转发后的对客往来/);
    }
    const calendarUrl = "/dashboard?view=inquiries&mode=communication&date=2024-02-12&year=2024";
    for (const cookie of [salesCookie, managerCookie]) {
      const html = await (await api(calendarUrl, cookie)).text();
      assert.match(html, /退信通知/);
      assert.equal(html.includes("/dashboard/mail/archive?id=" + customerReply.id), cookie === salesCookie);
    }
    assert.equal((await api("/dashboard/mail/archive?id=" + customerReply.id, colleagueCookie)).status, 404);
    assert.equal((await db.salesMatter.findUniqueOrThrow({ where: { id: pending.id } })).firstContactAt, null);
    await db.operatorForwardReceipt.update({ where: { archiveId: relay.id }, data: { status: "owner_conflict" } });
    assert.doesNotMatch(await relayView(buyerWork, salesCookie), /运营转发后的对客往来/);
    await db.operatorForwardReceipt.update({ where: { archiveId: relay.id }, data: { status: newReceipt.status } });
    passed("verified forwards connect the buyer reply across task, purchase and calendar while internal, Cc, bounced and conflicting mail cannot satisfy the response");

    const chainLinks = async (path, cookie) => {
      const response = await api(path, cookie);
      assert.equal(response.status,200);
      const html = parseDocument(await response.text());
      return DomUtils.findAll(el => el.name === "a" && DomUtils.textContent(el) === "查看往来原件", html.children)
        .map(el => new URL(el.attribs.href,origin).searchParams.get("id"));
    };
    const priorThread = await chainLinks(buyerWork,salesCookie);
    assert.ok(priorThread.includes(String(customerReply.id)));
    const later = [];
    async function buyerMail(parent, sender = newBuyer.task.peer) {
      const at = new Date(+sent + 40000 + sequence * 1000);
      return archive("inbox", {
        ...personalBox, sender, subject: replySubject, text: "Please check the revised dimensions.",
        occurredAt: at, mailboxAt: at, messageId: "<continuation-" + sequence + "@example.invalid>",
        recipients: { to: [primary], inReplyTo: parent.messageId },
      });
    }
    let parent = customerReply;
    for (let step = 0; step < 26; step++) {
      parent = await buyerMail(parent);
      later.push(parent);
    }
    const branch = await buyerMail(later[22]);
    later.push(branch, await buyerMail(branch));
    const unrelated = await buyerMail(later[14], "other@not-buyer.invalid");
    const orphan = await buyerMail(unrelated);
    const actual = await chainLinks(buyerWork,salesCookie);
    assert.equal(actual.length, priorThread.length + later.length);
    for (const row of later) assert.ok(actual.includes(String(row.id)));
    assert.ok(!actual.includes(String(unrelated.id)) && !actual.includes(String(orphan.id)));
    const lastId = later.at(-1).id;
    assert.equal((await api("/dashboard/mail/archive?id=" + lastId, colleagueCookie)).status,404);
    const salesCalendar = await (await api(calendarUrl, salesCookie)).text();
    assert.ok(salesCalendar.includes("/dashboard/mail/archive?id=" + lastId));
    const managed = await chainLinks(relayOperator,managerCookie);
    assert.ok(later.every(row => !managed.includes(String(row.id))));
    const overflow = [];
    for (let n = 0; n < 81; n++) overflow.push(await buyerMail(parent));
    assert.doesNotMatch(await relayView(buyerWork, salesCookie), /运营转发后的对客往来/);
    await db.mailFolderMessage.deleteMany({ where: { id: { in: [...later, unrelated, orphan, ...overflow].map(row => row.id) }, accountId: personal.id } });
    assert.deepEqual(await chainLinks(buyerWork,salesCookie),priorThread);
    passed("long forwarded conversations include verified branches beyond 12 hops, retaining access controls and the 80-message limit");

    const { verifiedManagedInbox } = await import("../../../src/lib/customer-mail/managed-inbox.ts");
    const { salesMailBindings } = await import("../../../src/lib/customers/sales-mail.ts");
    const keeperBox = await db.mailAccount.create({ data: {
      userId: owner.id, email: personal.email, imapHost: personal.imapHost, password: "fixture", uidValidity: 1n,
    } });
    await db.mailAccount.update({where:{id:personal.id},data:{uidValidity:1n}});
    try {
      const buyerCopy = await archive("inbox", {
        ...personalBox, folder:"INBOX", sender:newBuyer.task.peer, subject:replySubject, text:"Verifiable reply",
        occurredAt:new Date(+sent+60000), messageId:"<buyer-inbox-only@example.invalid>",
        recipients:{to:[primary],cc:[],inReplyTo:customerReply.messageId},
      });
      const local = await db.mailMessage.create({data:{
        userId:owner.id,accountId:keeperBox.id,uid:buyerCopy.uid,messageId:buyerCopy.messageId,
        subject:buyerCopy.subject,textContent:buyerCopy.text,htmlContent:"",fromAddress:buyerCopy.sender,
        receivedAt:buyerCopy.occurredAt,toAddress:[{...primary,name:"Display name"}],ccAddress:[],
      }});
      const lanes = await salesMailBindings(db);
      // This fixture runs in Node outside Next's server-component resolver.
      const serverContext=registerHooks({resolve(name,context,next){
        return next(name==="server-only"?"data:text/javascript,export%20%7B%7D":name,context);
      }});
      const {readSentScope}=await import("../../../src/lib/customer-mail/forward-sent-scope.ts")
        .finally(()=>serverContext.deregister());
      const scopeRequest={salesperson:sales.id,mailbox:personal.email,after:sent,
        parent:"<scope-forward@example.invalid>",peer:"check-scope@outside.invalid"};
      const viewer={userId:sales.id,teamRole:"sales",isCompanyManager:false,email:personal.email};
      const custodian={userId:owner.id,isCompanyManager:true};
      const scopeIds=[];
      try {
        const destination={address:scopeRequest.peer};
        const sample=async (binding,name,recipients,delta=2000)=>{
          const item=await archive("sent",{...binding,sender:personal.email,subject:"Scope verification",text:"Test",
            occurredAt:new Date(+sent+delta),messageId:"<scope-"+name+"@example.invalid>",recipients});
          scopeIds.push(item.id);
          return item.id;
        };
        const direct={to:[destination],cc:[],inReplyTo:scopeRequest.parent};
        const own=await sample(personalBox,"personal",direct);
        await sample(personalBox,"before",direct,-2000);
        await sample(personalBox,"copy",{to:[primary],cc:[destination],inReplyTo:"<other@example.invalid>"});
        const held=await sample({accountId:keeperBox.id,userId:owner.id,version:keeperBox.archiveGeneration},"managed",direct);
        const ownScope=await readSentScope(viewer,scopeRequest);
        const heldScope=await readSentScope(custodian,scopeRequest);
        assert.deepEqual(ownScope.hits.map(r=>r.id),[own]);
        assert.deepEqual(heldScope.hits.map(r=>r.id),[held]);
        assert.deepEqual([ownScope.managed,heldScope.managed],[false,true]);
        assert.deepEqual([ownScope.summary.direct,ownScope.summary.addressed,ownScope.summary.copied,heldScope.summary.copied].map(Number),[1,1,1,0]);
        assert.equal(await readSentScope({...viewer,userId:colleague.id},scopeRequest),null);
        assert.equal(await readSentScope({...viewer,email:scopeRequest.peer},scopeRequest),null);
        const unknown=await readSentScope(viewer,{...scopeRequest,peer:null});
        assert.equal(unknown.identifiable,false);
        assert.deepEqual(unknown.hits,[]);
        passed("sent coverage isolates custodians, dates, direct headers, external recipients and copies");
      } finally {
        await db.mailFolderMessage.deleteMany({where:{id:{in:scopeIds}}});
      }
      const {verifiedMirrors} = await import("../../../src/lib/customer-mail/archive-mirror.ts");
      const {recordMirrorEvidence} = await import("../../archive-mirror-evidence.mjs");
      const head = {
        folder:"INBOX", folderKey:createHash("sha256").update("INBOX").digest("hex"), uid:903991,
        messageId:"<buyer-legacy@test.invalid>", sender:newBuyer.task.peer, subject:"Updated scope",
        occurredAt:new Date(+sent+120000),recipients:{to:[primary],cc:[]},
      };
      const personalMail=await archive("inbox",{...personalBox,...head,text:"a pump"});
      const managedMail=await archive("inbox",{...head,accountId:keeperBox.id,version:keeperBox.archiveGeneration,text:"a \npump"});
      const ids=[personalMail.id];
      const findProof=async(viewer=owner.id)=>(await verifiedMirrors(db,viewer,lanes,ids)).get(personalMail.id);
      const source=Buffer.from("From: "+head.sender+"\r\nTo: "+primary.address+"\r\nSubject: "+head.subject+
        "\r\nMessage-ID: "+head.messageId+"\r\nDate: "+head.occurredAt.toUTCString()+"\r\nContent-Type: text/plain; format=flowed\r\n\r\na \r\npump");
      const transport=async account=>{
        assert.ok([personal.id,keeperBox.id].includes(account));
        return {
          mailbox:{readOnly:true,path:"INBOX",uidValidity:1n},
          async getMailboxLock(path,opts){assert.equal(path,"INBOX");assert.equal(opts.readOnly,true);return {release(){}};},
          async fetchOne(uid,query,opts){
            assert.equal(uid,String(head.uid));assert.ok(opts.uid);
            return {uid:head.uid,bodyStructure:{type:"text/plain",parameters:{format:"flowed"}},size:source.length,
              source,bodyParts:new Map([["1",Buffer.from("a \r\npump")]])};
          },
        };
      };
      try {
        assert.equal(await findProof(),undefined);
        const receipt=await recordMirrorEvidence(db,owner.id,ids,transport);
        assert.deepEqual(receipt.pending,[]);
        assert.equal(receipt.inserted,1);
        assert.equal((await recordMirrorEvidence(db,owner.id,ids,transport)).inserted,0);
        assert.equal(await findProof(),managedMail.id);
        assert.equal(await findProof(colleague.id),undefined);
        assert.equal(await findProof(sales.id),undefined);
        for(const [item,field,value] of [[managedMail,"html","changed"],[personalMail,"text","updated"],
          [managedMail,"uid",903992],[managedMail,"recipients",{to:[primary],cc:[primary]}]]){
          await db.mailFolderMessage.update({where:{id:item.id},data:{[field]:value}});
          assert.equal(await findProof(),undefined,field);
          await db.mailFolderMessage.update({where:{id:item.id},data:{[field]:item[field]}});
        }
        for(const [field,value] of [["uidValidity",2n],["connectionVersion",keeperBox.connectionVersion+1],
          ["archiveGeneration",keeperBox.archiveGeneration+1],["status",0]]){
          await db.mailAccount.update({where:{id:keeperBox.id},data:{[field]:value}});
          assert.equal(await findProof(),undefined,field);
          await db.mailAccount.update({where:{id:keeperBox.id},data:{[field]:keeperBox[field]}});
        }
        assert.equal(await findProof(),managedMail.id);
        passed("managed MIME evidence is scoped to a live mailbox, exact renderings and generation, with replay and invalidation");
      } finally {
        await db.archiveMirrorEvidence.deleteMany({where:{personalId:personalMail.id}});
        await db.mailFolderMessage.deleteMany({where:{id:{in:[personalMail.id,managedMail.id]}}});
      }
      const findCopy = async (userId=owner.id) => (await verifiedManagedInbox(userId,lanes,[buyerCopy.id])).get(buyerCopy.id);
      assert.equal((await findCopy())?.id,local.id);
      assert.equal(await findCopy(colleague.id),undefined);
      for (const [key,value] of [["textContent","Changed"],["ccAddress",[primary]],["uid",buyerCopy.uid+1],
        ["deletedAt",new Date()],["sourceArchiveGeneration",99]]) {
        await db.mailMessage.update({where:{id:local.id},data:{[key]:value}});
        assert.equal(await findCopy(),undefined,key);
        await db.mailMessage.update({where:{id:local.id},data:{[key]:local[key]}});
      }
      assert.equal((await findCopy())?.id,local.id);
      await archive("inbox",{accountId:keeperBox.id,folder:"INBOX",sender:buyerCopy.sender,subject:buyerCopy.subject,
        text:"A conflicting copy",occurredAt:buyerCopy.occurredAt,messageId:buyerCopy.messageId,recipients:buyerCopy.recipients});
      assert.equal(await findCopy(),undefined);
    } finally {
      await db.mailMessage.deleteMany({where:{accountId:keeperBox.id}});
      await db.mailFolderMessage.deleteMany({where:{accountId:keeperBox.id}});
      await db.mailAccount.delete({where:{id:keeperBox.id}});
      await db.mailAccount.update({where:{id:personal.id},data:{uidValidity:personal.uidValidity}});
    }
    passed("managed inbox evidence needs the same active mailbox, UID, body and recipients without a contradictory archive");

    // A later projection or task can arrive after the Sent cursor has advanced.
    const waitingTask = await seed("late-task", same, { live: true });
    const unchanged = await seed("manual-owner", same, { live: true });
    const changed = await seed("altered-forward", same, { live: true });
    const absent = await seed("missing-task", same, { live: true });
    const held = [waitingTask, unchanged, changed, absent];
    await db.firstContactTask.updateMany({ where: { id: { in: held.map(x => x.task.id) } }, data: { anchorId: null } });
    await syncOperations("increment", { pages: 500, work: 10000 });
    const lateMail = await seed("late-original", same, { live: true });
    const sentStamp = new Date(+sent + 8000);
    await db.mailFolderMessage.update({ where: { id: lateMail.forward.id }, data: { mailboxAt: sentStamp } });
    const lookup = sample => db.operatorForwardReceipt.findUniqueOrThrow({ where: { archiveId: sample.forward.id } });
    const minute = n => new Date(+now + 60000 * n);
    await registerOperatorForwards(now);
    assert.equal((await lookup(lateMail)).status, "original_pending");
    for (const sample of held) {
      const receipt = await lookup(sample);
      assert.equal(receipt.status, "task_pending");
      assert.equal(receipt.retryCount, 0);
      assert.deepEqual(receipt.retryAt, minute(1));
    }
    assert.match(await relayView(url, managerCookie), /下次自动核对时间/);
    await syncOperations("increment", { pages: 500, work: 10000 });
    for (const item of held.slice(0, 3)) {
      await db.firstContactTask.update({ where: { id: item.task.id }, data: { anchorId: item.task.anchorId,
        ...(item === unchanged && { assigneeId: colleague.id, assignedAt: now }) } });
    }
    await db.mailFolderMessage.update({ where: { id: changed.forward.id }, data: { text: "Modified after first read" } });
    await registerOperatorForwards(new Date(+minute(1) - 1));
    assert.equal((await lookup(waitingTask)).retryCount, 0);
    const cursorAt = () => db.operatorForwardCursor.findFirstOrThrow({ where: { accountId: box.id } });
    const checkpoint = await cursorAt();
    assert.deepEqual(await Promise.all([registerOperatorForwards(minute(1)), registerOperatorForwards(minute(1))]), [0,0]);
    assert.deepEqual(await cursorAt(), checkpoint);
    for (const sample of [waitingTask, lateMail]) {
      const row = await lookup(sample);
      assert.equal(row.status, "assigned_matter");
      assert.equal(row.retryCount, 1);
      assert.equal(row.retryAt, null);
      assert.equal(row.taskId, sample.task.id);
      assert.deepEqual(row.occurredAt, sample === lateMail ? sentStamp : sent);
      const matter = await db.salesMatter.findUniqueOrThrow({ where: { legacyTaskId: sample.task.id } });
      assert.equal(matter.id, row.matterId);
      assert.equal(matter.assigneeId, sales.id);
      assert.deepEqual(matter.receivedAt, received);
      assert.equal(matter.firstContactAt, null);
      assert.equal(await db.salesMatterActivity.count({ where: { matterId: matter.id, kind: "assigned" } }), 1);
      assert.ok((await relayView("/dashboard?view=workbench&matter=" + matter.id, salesCookie)).includes(sample.incoming.subject));
    }
    assert.equal((await lookup(unchanged)).status, "task_conflict");
    assert.equal((await db.firstContactTask.findUniqueOrThrow({ where: { id: unchanged.task.id } })).assigneeId, colleague.id);
    assert.equal((await lookup(changed)).status, "evidence_changed");
    assert.equal((await db.firstContactTask.findUniqueOrThrow({ where: { id: changed.task.id } })).assigneeId, null);
    assert.equal((await lookup(multiple)).retryCount, 0);
    for (const elapsed of [5,20,80,320,1040]) {
      assert.deepEqual((await lookup(absent)).retryAt, minute(elapsed));
      await registerOperatorForwards(minute(elapsed));
    }
    const exhausted = await lookup(absent);
    assert.equal(exhausted.retryAt, null);
    assert.equal(exhausted.retryCount, 6);
    assert.equal(exhausted.status, "task_pending");
    await registerOperatorForwards(minute(2000));
    assert.deepEqual(await lookup(absent), exhausted);
    assert.equal((await lookup(waitingTask)).retryCount, 1);
    assert.match(await relayView(url, managerCookie), /仍缺少分配依据，请人工核对/);
    passed("delayed original and task recover after cursor advance exactly once, with bounded retries and no override of changed evidence or assignments");

    // A real-time inbox row can exist before its archive mirror. Keep its access separate from the operator's Sent copy.
    const routed = lateMail.forward;
    const liveForward = await db.mailMessage.create({ data: {
      accountId: personal.id, userId: sales.id, sourceArchiveGeneration: personal.archiveGeneration,
      messageId: routed.messageId, subject: routed.subject, textContent: routed.text,
      receivedAt: routed.occurredAt, deliveryAt: new Date(+sentStamp + 1000),
      fromAddress: routed.sender, toAddress: [primary], ccAddress: [cc],
    } });
    inboxIds.push(liveForward.id);
    const liveRoute = "/dashboard/followups/first-contact?task=" + lateMail.task.id;
    const liveReply = await sendReply("Re: " + routed.subject, lateMail.task.peer, new Date(+sentStamp + 60000), routed);
    for (const cookie of [salesCookie, managerCookie]) {
      const response = await api(liveRoute, cookie);
      const html = await response.text();
      assert.equal(response.status, 200);
      assert.match(html, /核实对客邮件回复/);
      assert.equal(html.includes("/dashboard/mail/archive?id=" + liveReply.id), cookie === salesCookie);
    }
    assert.doesNotMatch(await relayView(liveRoute, colleagueCookie), /late-original@new-purchase/);
    await db.mailMessage.update({ where: { id: liveForward.id }, data: { textContent: routed.text + " changed" } });
    assert.doesNotMatch(await relayView(liveRoute, salesCookie), /核实对客邮件回复/);
    await db.mailMessage.update({ where: { id: liveForward.id }, data: { textContent: routed.text, toAddress: [cc] } });
    assert.doesNotMatch(await relayView(liveRoute, salesCookie), /核实对客邮件回复/);
    await db.mailMessage.update({ where: { id: liveForward.id }, data: { toAddress: [primary] } });
    await archive("inbox", { ...personalBox, sender: routed.sender, subject: "Conflicting copy", text: routed.text,
      messageId: routed.messageId, occurredAt: routed.occurredAt, recipients: routed.recipients });
    assert.doesNotMatch(await relayView(liveRoute, salesCookie), /核实对客邮件回复/);
    assert.equal((await db.firstContactTask.findUniqueOrThrow({ where: { id: lateMail.task.id } })).doneAt, null);
    passed("a delayed forward with a distinct sent timestamp can use the exact live inbox until archive arrives; mismatches never give credit or widen original access");
    const {attachConfirmedOriginal}=await import("../../../src/lib/customer-mail/reconcile-briefings.ts");
    for (const type of ["ask","in"]){
      const sample=await seed("post-"+type,same,{live:true});
      await db.firstContactTask.delete({where:{id:sample.task.id}});
      await db.inquiryMailEvent.update({where:{id:sample.task.anchorId},data:{type}});
      const m=sample.incoming;
      const i={source:"客户直接来信",kind:"邮件询盘",mailbox:box.email.toLowerCase(),peer:m.fromAddress,
        originalMessageId:m.messageId,originalSender:m.fromAddress,originalSubject:m.subject,need:m.textContent,
        at:m.receivedAt.toISOString(),href:"/dashboard/mail/evidence?source=inbox&id="+m.id+"&account="+box.id+"&generation="+box.archiveGeneration};
      assert.equal(await attachConfirmedOriginal(owner.id,box,{...i,originalSender:"other@fixture.invalid"}),false);
      assert.equal(await attachConfirmedOriginal(owner.id,box,{...i,originalSubject:"Re: "+m.subject}),false);
      assert.equal(await attachConfirmedOriginal(owner.id,box,i),true);
      const created=await db.firstContactTask.findFirstOrThrow({where:{sourceMessageId:m.id}});
      taskIds.push(created.id);eventIds.push(created.anchorId);
      assert.equal(created.assigneeId,null);
      assert.equal(created.doneAt,null);
      assert.equal(await attachConfirmedOriginal(owner.id,box,i),false);
      assert.equal(await db.firstContactTask.count({where:{sourceMessageId:m.id}}),1);
      assert.equal((await db.inquiryMailEvent.findUniqueOrThrow({where:{id:sample.task.anchorId}})).type,type);
    }
    passed("late ask and in produce a single unassigned intake without changing the original or inventing contact");
  } finally {
    await db.salesDepartureCustomer.deleteMany({ where: { userId: colleague.id } });
    await db.salesDeparture.deleteMany({ where: { userId: colleague.id } });
    await db.dossierHandoff.deleteMany({ where: { customerId: { in: departureCustomers } } });
    const matters = await db.salesMatter.findMany({
      where: { OR: [{ customerId: { in: departureCustomers } }, { legacyTaskId: { in: taskIds } }] }, select: { id: true },
    });
    await db.salesMatterAction.deleteMany({ where: { matterId: { in: matters.map(matter => matter.id) } } });
    await db.salesMatterActivity.deleteMany({ where: { matterId: { in: matters.map(matter => matter.id) } } });
    await db.salesMatter.deleteMany({ where: { id: { in: matters.map(matter => matter.id) } } });
    await db.procurementProject.deleteMany({ where: { customerId: { in: departureCustomers } } });
    await db.operatorForwardReceipt.deleteMany({ where: { archiveId: { in: archiveIds } } });
    await db.operatorForwardCursor.deleteMany({ where: { accountId: box.id } });
    await db.collectionPlan.delete({ where: { accountId: box.id } });
    await db.firstContactCustomerDeadline.deleteMany({ where: { taskId: { in: taskIds } } });
    await db.firstContactTask.deleteMany({ where: { id: { in: taskIds } } });
    await db.inquiryMailEvent.deleteMany({ where: { id: { in: eventIds } } });
    await db.mailMessage.deleteMany({ where: { id: { in: inboxIds } } });
    await db.mailFolderMessage.deleteMany({ where: { id: { in: archiveIds } } });
    if (personal) await db.mailAccount.delete({ where: { id: personal.id } });
    await db.customer.deleteMany({ where: { id: { in: departureCustomers } } });
    await db.user.delete({ where: { id: colleague.id } });
    await syncOperations("rebuild", { pages: 500, work: 10000 });
  }
}
