import assert from "node:assert/strict";
import { modelEvidenceFixture } from "./model-evidence-fixture.mjs";
import { inboxCopyFixture } from "./inbox-copy-fixture.mjs";
import { dailyInquiriesFixture } from "./daily-inquiries-fixture.mjs";
import { profilesFile, readProfileFacts } from "../../../src/lib/customer-mail/reviewed-profiles.ts";
import { applyReviewedProfiles } from "../../apply-reviewed-profiles.mjs";
import { unlink, writeFile } from "node:fs/promises";
import { salesFile, salesSourceStamps, readVerifiedSales } from "../../../src/lib/customer-mail/reviewed-sales.ts";
import { openReviewDatabase, bindingSql, select } from "../../../src/lib/customer-mail/store.ts";
import { fillReviewedCustomers } from "../../apply-reviewed-sales.mjs";
import { createHash } from "node:crypto";
import { persistFetchedMessages } from "../../../src/lib/imap/sync.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { operationsStore, operationsStats } from "../../../src/lib/customer-mail/store.ts";
import { protectedDataFingerprint } from "../../protected-data.mjs";

export async function projectFixture({ db, owner, sales, passed }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  const mailbox = (userId, email) =>
    db.mailAccount.create({ data: { userId, email, imapHost: "192.0.2.5", password: "unused-fixture" } });
  const pub = await mailbox(owner.id, "info@staff.example.invalid");
  const copySql = await openReviewDatabase();
  try { await inboxCopyFixture(copySql, pub, passed); } finally { await copySql.end(); }
  const historical = await mailbox(owner.id, "former@staff.example.invalid");
  const rep = await mailbox(sales.id, "repone@staff.example.invalid");
  const since = Date.UTC(2025, 0, 1);
  const peer = "purchase@fixture-factory.invalid",
    alias = "plant@fixture-project.invalid",
    independent = "engineer@fixture-factory.invalid";
  const ambiguous = "shared@fixture-trade.invalid";
  const target = await db.customer.create({
    data: {
      userId: sales.id,
      ownerId: sales.id,
      customerName: "Factory contact",
      companyName: "Fixture Crane Plant",
      email: peer,
      interestedProduct: "Bridge welding fixtures",
      status: "成交",
      followupStatus: "跟进中",
      nextAction: "Confirm installation date",
    },
  });
  await db.customerContact.create({
    data: { userId: sales.id, customerId: target.id, name: "Fixture plant office", email: alias },
  });
  const companies = [
    "Alderport Handling",
    "Birchway Fabrication",
    "Copperfield Rail",
    "Dalehaven Motors",
    "Elmbridge Tooling",
    "Fernwick Engineering",
    "Glenport Assembly",
    "Harborvale Systems",
    "Ironwell Electric",
    "Juniperline Equipment",
    "Keystone Weld Works",
    "Lakehaven Transit",
    "Meadowpeak Axles",
    "Northmere Machinery",
    "Oakbridge Automation",
    "Pinegate Fabrication",
    "Quarryfield Presses",
    "Riverbend Fixtures",
    "Stonehaven Vehicles",
    "Timberline Tooling",
    "Umberport Handling",
    "Valecrest Robotics",
    "Westmere Cranes",
    "Yarrowbrook Industrial",
  ];
  const needs = [
    "桥式起重机焊接工装",
    "客车车身总拼线报价",
    "底盘定位夹具图纸",
    "CKD 重卡装配线方案",
    "电动输送链选型",
    "焊装工位节拍与配置",
    "车轴装配试验台",
    "涂装线改造和交付周期",
  ];
  const directory = companies.map((company, i) => ({
    company,
    owner: i < 16 ? sales : owner,
    won: i < 21,
    status: i % 2 ? "待交接" : i % 8 === 0 ? "沉默" : i % 8 === 4 ? "已丢" : "跟进中",
  }));
  await db.customer.createMany({
    data: directory.map(({ company, owner: rep, status, won }, i) => ({
      userId: rep.id,
      ownerId: rep.id,
      customerName: "Roster " + String(i + 1).padStart(2, "0"),
      companyName: company,
      country: i === 0 ? "日本" : i === directory.length - 1 ? "Japan" : null,
      email: "projects@" + company.split(" ")[0].toLowerCase() + ".invalid",
      interestedProduct: needs[i % needs.length],
      status: won ? (i % 2 === 0 ? "成交" : "已成交") : "新客户",
      followupStatus: status,
      nextFollowupAt: new Date(Date.now() + (i === 2 ? 5 : -1) * 86400000),
      lastActivityAt: new Date(since + i * 86400000),
    })),
  });
  const roster = await db.customer.findMany({
    where: { customerName: { startsWith: "Roster " } },
    orderBy: { customerName: "asc" },
    select: { id: true },
  });
  await db.followupRecord.createMany({
    data: roster.map((c, i) => ({
      userId: directory[i].owner.id,
      customerId: c.id,
      followupAt: new Date(since - i * 86400000),
      content: "Confirmed fixture drawing",
    })),
  });
  await db.customerActivity.createMany({
    data: roster.flatMap((c, i) =>
      Array.from({ length: (i % 4) + 1 }, (_, j) => ({
        userId: directory[i].owner.id,
        customerId: c.id,
        activityType: "mail",
        relatedType: "mail_sent",
        title: directory[i].company + " drawing revision " + (j + 1),
        occurredAt: new Date(since - i * 86400000 - (j + 1) * 3600000),
        mailKey: createHash("sha256")
          .update("roster-envelope-" + i + "-" + j)
          .digest("hex"),
      })),
    ),
  });
  await db.customer.createMany({
    data: [
      "Ashgate Assembly",
      "Baymere Vehicles",
      "Cedarston Rail",
      "Driftwood Axles",
      "Everwell Conveyors",
      "Flintport Welding",
      "Greybrook Motors",
    ].map((company, i) => ({
      userId: owner.id,
      customerName: company,
      companyName: company,
      email: "office@" + company.split(" ")[0].toLowerCase() + ".invalid",
      interestedProduct: needs[i],
      nextFollowupAt: new Date(Date.now() - 86400000),
      followupStatus: "待交接",
    })),
  });
  await db.customer.createMany({
    data: ["East", "West"].map((s) => ({
      userId: owner.id, customerName: "Ambiguous " + s, email: ambiguous, status: "成交",
    })),
  });
  const subject = "Fixture gantry welding line",
    body = "Please quote welding fixtures for our plant.";
  const mail = (id, from = peer, box = pub, textContent = body, sub = subject) => ({
    uid: id,
    messageId: "<fixture-" + id + "@example.invalid>",
    fromAddress: from,
    fromName: "Fixture Buyer",
    toAddress: [{ address: box.email }],
    ccAddress: [],
    subject: sub,
    textContent: textContent + "\nFixture record " + String(id).padStart(3, "0"),
    htmlContent: null,
    receivedAt: new Date(since + id * 60000),
  });
  const deposit = (box, messages) =>
    persistFetchedMessages({ userId: box.userId, accountId: box.id, mailboxVersion: box.connectionVersion, messages });
  const archive = async (box, message, kind = "inbox", to = box.email) =>
    db.mailFolderMessage.create({
      data: {
        userId: box.userId,
        accountId: box.id,
        version: box.archiveGeneration,
        folderKey: createHash("sha256").update(kind).digest("hex"),
        folder: kind === "sent" ? "Sent" : "INBOX",
        kind,
        validity: 1n,
        uid: message.uid,
        messageId: message.messageId,
        subject: message.subject,
        sender: message.fromAddress,
        recipients: { to: [{ address: to }], cc: [] },
        occurredAt: message.receivedAt,
        text: message.textContent,
        html: message.htmlContent || "",
      },
    });
  await deposit(pub, [mail(1)]);
  const first = await syncOperations("increment");
  assert.equal(first.busy, false);
  assert.equal(first.project.failed, 0);
  const read = (fn) => {
    const s = operationsStore(true);
    try {
      return fn(s);
    } finally {
      s.close();
    }
  };
  const find = (address) =>
    read((s) => {
      const row = s
        .prepare("SELECT d.id,d.state,d.summary FROM dossiers d JOIN membership m ON m.dossier=d.id WHERE m.peer=?")
        .get(address);
      return row && { id: row.id, state: row.state, ...JSON.parse(row.summary) };
    });
  const initial = find(peer);
  assert(initial?.hasBusiness);
  assert.equal(initial.messages, 1);
  await deposit(pub, [
    ...Array.from({ length: 25 }, (_, i) => mail(i + 2)),
    mail(29, alias),
    mail(30, independent),
    mail(31, ambiguous),
    mail(
      34,
      "events@fixture-association.invalid",
      pub,
      "Membership renewal and newsletter.",
      "Annual general assembly",
    ),
    mail(35, "supplier@fixture-vendor.invalid", pub, "We can offer you our catalogue and price list.", "Our offers"),
    mail(
      36,
      "routing@fixture-platform.invalid",
      pub,
      "Lead has been reassigned to another seller.",
      "Lead reassignment",
    ),
  ]);
  await archive(pub, mail(1)); // Same original in the inbox and the folder archive.
  const folder = await archive(pub, mail(27));
  await deposit(rep, [mail(28, peer, rep)]);
  await deposit(historical, [mail(32, "past@fixture-history.invalid", historical)]);
  const forward = mail(
    33,
    pub.email,
    pub,
    "Please follow up with this customer.\n-----Original Message-----\nFrom: Buyer <handoff@fixture-transfer.invalid>\nSubject: Gantry project\n\nPlease quote welding fixtures.",
    "Fwd: Gantry project",
  );
  await archive(pub, forward, "sent", rep.email);
  const checkpoint = read((s) => operationsStats(s).checkpoints);
  const protectionConnection = await openReviewDatabase();
  let protectedBefore;
  try { protectedBefore = await protectedDataFingerprint(protectionConnection); }
  finally { await protectionConnection.end(); }
  await assert.rejects(
    syncOperations("increment", {
      fault: () => {
        throw Error("fixture rollback");
      },
    }),
    /fixture rollback/,
  );
  assert.deepEqual(
    read((s) => operationsStats(s).checkpoints),
    checkpoint,
  );
  assert.equal(find(peer).messages, 1);
  const concurrent = await Promise.all([syncOperations("increment"), syncOperations("increment")]);
  assert(concurrent.some((r) => !r.busy));
  assert.equal((await syncOperations("increment")).changed, 0);
  await syncOperations("rebuild");
  const protectionAfter = await openReviewDatabase();
  try { assert.deepEqual(await protectedDataFingerprint(protectionAfter), protectedBefore); }
  finally { await protectionAfter.end(); }
  passed("projection rollback, concurrent increment and rebuild preserve every protected business row");
  assert.equal(find(peer).id, initial.id);
  assert.equal(find(peer).messages, 28);
  assert.notEqual(find(independent).id, initial.id);
  assert.notEqual(find(alias).id, initial.id);
  assert(find("handoff@fixture-transfer.invalid").hasBusiness);
  assert.equal(find("past@fixture-history.invalid").business.handler, "待交接");
  for (const from of [
    "events@fixture-association.invalid",
    "supplier@fixture-vendor.invalid",
    "routing@fixture-platform.invalid",
  ])
    assert(!find(from)?.hasBusiness);
  passed(
    "projection rollback, concurrent increment, repeated originals, same-domain separation, historical ownership and explicit handoff",
  );
  const last = find(peer).business.last;
  await deposit(pub, [mail(37, peer, pub, "Lead has been reassigned to a different seller.", "Lead reassignment")]);
  await syncOperations("increment");
  assert.deepEqual(find(peer).business.last, last);
  assert.equal(find(peer).messages, 29);
  // A stored projection can use a normalized company label while the corroborating sender keeps its legal spelling.
  const labelEmail = "desk@northbank-group.invalid",
    labelName = "NORTHBANK GLOBAL HOLDINGS LIMITED";
  await db.customer.create({ data: { userId: owner.id, customerName: labelEmail, email: labelEmail } });
  await deposit(pub, [
    {
      ...mail(38, labelEmail, pub, "Please quote a welding assembly line for our plant.", "Truck assembly RFQ"),
      fromName: labelName,
    },
  ]);
  await syncOperations("increment");
  const daily = await dailyInquiriesFixture({db,owner,sales,pub,rep,mail,archive,deposit,passed});
  await modelEvidenceFixture({ db, owner, pub, archive, mail, passed });
  const labelDossier = find(labelEmail);
  assert(labelDossier?.hasBusiness);
  const snapshot = operationsStore();
  try {
    snapshot
      .prepare(
        "UPDATE dossiers SET summary=json_set(summary,'$.organization.name',?,'$.organization.companyVerified',json('true'),'$.contacts',json_array(?)) WHERE id=?",
      )
      .run("Northbank Global Holding Limited", labelName, labelDossier.id);
  } finally {
    snapshot.close();
  }
  const inbox = await db.mailMessage.findFirstOrThrow({ where: { userId: owner.id, messageId: mail(1).messageId } });
  const ownOriginal = await db.mailMessage.findFirstOrThrow({
    where: { userId: sales.id, messageId: mail(28, peer, rep).messageId },
  });
  await db.customerActivity.create({
    data: {
      userId: sales.id,
      customerId: target.id,
      relatedType: "mail_received",
      relatedId: ownOriginal.id,
      activityType: "mail",
      title: "Fixture sales original",
      mailKey: createHash("sha256").update("fixture-sales-activity").digest("hex"),
      occurredAt: ownOriginal.receivedAt,
    },
  });
  // Folder copies and historical sent envelopes exercise the two different paginated readers.
  for (let i = 1; i <= 26; i++) {
    const name = "Folder fixture " + String(i).padStart(2, "0");
    await archive(pub, mail(100 + i, "notice@fixture-archive.invalid", pub, "Historic folder sample", name));
  }
  await db.customerActivity.createMany({
    data: Array.from({ length: 11 }, (_, i) => ({
      userId: sales.id,
      customerId: target.id,
      activityType: "mail",
      relatedType: "mail_sent",
      title: "Older fixture envelope " + String(i + 1).padStart(2, "0"),
      occurredAt: new Date(since - i * 60000),
      mailKey: createHash("sha256")
        .update("fixture-historical-envelope-" + i)
        .digest("hex"),
    })),
  });
  const names = Array.from({ length: 21 }, (_, i) => String(i + 1).padStart(2, "0"));
  await db.user.createMany({
    data: names.map((n, i) => ({
      username: "reserve-" + n,
      email: "reserve-" + n + "@example.invalid",
      passwordHash: sales.passwordHash,
      createdAt: new Date(since - i * 60000),
    })),
  });
  await db.lead.createMany({
    data: names.map((n, i) => ({
      userId: owner.id,
      sourceType: "website",
      leadNo: "fixture-website-" + n,
      title: "Inquiry roster " + n,
      createdAt: new Date(since - i * 60000),
    })),
  });
  const sql = await openReviewDatabase();
  try {
    const boxes = (await select(sql, bindingSql)).filter(b => b.uid === String(owner.id));
    const [stamp] = await salesSourceStamps(sql, [String(folder.id)]);
    const fact = { peer, field: "country", value: "JP", basis: "fixture", refs: [{source:"archive",id:stamp.id,seal:stamp.seal}] };
    await writeFile(profilesFile(), JSON.stringify({version:1, facts:[fact]}), {mode:0o600});
    assert.equal((await readProfileFacts(boxes)).get(peer)[0].value,"JP");
    const plan = [{peer, field:"country", id:String(target.id), value:"日本"}];
    assert.equal((await applyReviewedProfiles(String(owner.id),plan)).fields,1);
    await assert.rejects(applyReviewedProfiles(String(sales.id),plan,true));
    await assert.rejects(applyReviewedProfiles(String(owner.id),[{...plan[0],value:"美国"}],true));
    assert.equal((await applyReviewedProfiles(String(owner.id),plan,true)).fields,1);
    assert.equal((await applyReviewedProfiles(String(owner.id),plan,true)).fields,0);
    await db.customer.update({where:{id:target.id},data:{country:null}});
    await unlink(profilesFile());
    const common = { slug: "fixture-reviewed", crmId: String(target.id), peer, company: "Fixture Crane Plant",
      contact: "Fixture Buyer", country: "测试地区", role: "测试采购", project: "已核设备合同", outcome: "测试客户提交签署合同",
      limits: "尾款尚待确认", result: "won", oldLabel: "测试旧看板一",
      proofs: [{ id: stamp.id, seal: stamp.seal, label: "测试合同原件" }] };
    const pending = { ...common, crmId: undefined, peer: undefined, slug: "fixture-pending", oldLabel: "测试旧看板二", result: "review" };
    const invalid = { ...common, slug: "fixture-stale", proofs: [{...common.proofs[0], seal: "0".repeat(64)}] };
    await writeFile(salesFile(), JSON.stringify({ version: 1, profiles: [common, pending, invalid] }), {mode: 0o600});
    assert.deepEqual((await readVerifiedSales(boxes)).map(x => x.slug), [common.slug, pending.slug]);
    assert.deepEqual(await readVerifiedSales(boxes.map(b => ({ ...b, uid: String(sales.id) }))), []);
    assert((await fillReviewedCustomers(String(owner.id))).fields >= 1);
    assert.equal((await db.customer.findUnique({where:{id:target.id}})).country, null);
    assert((await fillReviewedCustomers(String(owner.id), true)).fields >= 1);
    assert.equal((await fillReviewedCustomers(String(owner.id), true)).fields, 0);
    const updated = await db.customer.findUnique({where:{id:target.id}});
    assert.equal(updated.country, "测试地区"); assert.equal(updated.interestedProduct, "Bridge welding fixtures");
    assert.equal(updated.status, "成交"); assert.equal(updated.ownerId, sales.id);
    await assert.rejects(fillReviewedCustomers(String(sales.id), true));
    passed("sealed sale originals, mailbox permissions, blank-field updates and idempotent replay");
  } finally { await sql.end(); }
  passed("new mail updates the same customer; later notification leaves the last business communication intact");
  return {
    daily,
    directory: directory.map(({ company, owner: rep, status, won }) => ({ company, owner: rep.username, status, won })),
    labelEmail,
    labelName,
    crm: String(target.id),
    relatedMail: String(initial.id),
    independent: "mail-" + find(independent).id,
    ambiguous: "mail-" + find(ambiguous).id,
    ownId: String(ownOriginal.id),
    inboxId: String(inbox.id),
    archiveId: String(folder.id),
    inboxBox: String(pub.id),
    peer,
    alias,
  };
}
