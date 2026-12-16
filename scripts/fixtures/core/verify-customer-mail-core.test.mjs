import test from "node:test";
import assert from "node:assert/strict";
import dns, { Resolver } from "node:dns/promises";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { explicitHandoff, historicalBuyerRequest } from "../../../src/lib/customer-mail/classify.ts";
import { salesChannelPolicy } from "../../../src/lib/customer-mail/identity.ts";
import { imapTarget, publicAddress } from "../../../src/lib/imap/target.ts";

import { customerTitle, customerNextStep } from "../../../src/lib/customers/service.ts";

const forwarded = "\n-----Original Message-----\nFrom: Buyer <buyer@example.invalid>\nPlease quote a welding line.";

test("explicit operator handoff is distinct from FYI and platform reassignment", () => {
  assert(explicitHandoff("请跟进。" + forwarded, "Fwd: Welding line"));
  assert(explicitHandoff("Please follow up." + forwarded, "Fwd: Welding line"));
  assert(!explicitHandoff("FYI" + forwarded, "Fwd: Welding line"));
  assert(!explicitHandoff("Please follow up." + forwarded, "Lead reassignment"));
});

test("FormerSales remains historical and cannot receive a new assignment", () => {
  const policy = salesChannelPolicy(["repone@staff.example.invalid", "reptwo@staff.example.invalid", "former@staff.example.invalid"]);
  assert.equal(policy.historical.has("former@staff.example.invalid"), true);
  assert.equal(policy.active.has("former@staff.example.invalid"), false);
  assert.equal(policy.active.has("repone@staff.example.invalid"), true);
  assert.equal(policy.active.has("reptwo@staff.example.invalid"), true);
});

test("IMAP target accepts only globally routable resolved addresses", async () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.1.1", "192.168.1.1", "::1", "fe80::1", "fd00::1"]) {
    assert.equal(publicAddress(address), false);
    await assert.rejects(imapTarget("mail.example.com", 993, async () => [{ address }]));
  }
  const target = await imapTarget("mail.example.com", 993, async () => [{ address: "8.8.8.8" }]);
  assert.deepEqual(target, { host: "8.8.8.8", servername: "mail.example.com" });
  await assert.rejects(
    imapTarget("mail.example.com", 993, async () => [{ address: "8.8.8.8" }, { address: "127.0.0.1" }]),
  );
});

test("encrypted DNS fallback keeps the trusted IMAP host and rejects unsafe answers", async (context) => {
  const saved = Object.fromEntries(["CRM_IMAP_PROVIDER_DNS", "CRM_IMAP_PROVIDER_DOH"].map(key => [key, process.env[key]]));
  context.after(() => {
    context.mock.restoreAll();
    syncBuiltinESMExports();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.CRM_IMAP_PROVIDER_DNS = "223.5.5.5";
  delete process.env.CRM_IMAP_PROVIDER_DOH;
  const hostname = "imap.qiye.163.com";
  let conventional = ["198.18.0.27"];
  context.mock.method(Resolver.prototype, "resolve4", async () => conventional);
  context.mock.method(dns, "lookup", async () => [{ address: "198.18.0.50", family: 4 }]);
  syncBuiltinESMExports();
  const calls = [];
  const replies = [];
  context.mock.method(https, "get", (options, onResponse) => {
    calls.push(options);
    const response = Readable.from([JSON.stringify(replies.shift())]);
    response.statusCode = 200;
    queueMicrotask(() => onResponse(response));
    return new EventEmitter();
  });
  await assert.rejects(imapTarget(hostname, 993));
  assert.equal(calls.length, 0);

  process.env.CRM_IMAP_PROVIDER_DOH = "cloudflare,google";
  const answer = (addresses, name = `${hostname}.`) => ({
    Status: 0, Question: [{ name, type: 1 }], Answer: addresses.map(data => ({ type: 1, data })),
  });
  replies.push(answer(["43.110.30.145", "198.18.0.27"]), answer(["43.110.30.120"], hostname));
  assert.deepEqual(await imapTarget(hostname, 993), { host: "43.110.30.120", servername: hostname });
  assert.deepEqual(calls.map(call => [call.hostname, call.servername, call.headers.host, call.rejectUnauthorized]), [
    ["1.1.1.1", "cloudflare-dns.com", "cloudflare-dns.com", true],
    ["8.8.8.8", "dns.google", "dns.google", true],
  ]);
  assert.equal(new URL(calls[0].path, "https://cloudflare-dns.com").searchParams.get("name"), `${hostname}.`);
  assert.ok(calls.every(call => call.agent === false));

  replies.push(answer(["43.110.30.145"], "unrelated.example."), answer(["127.0.0.1"]));
  await assert.rejects(imapTarget(hostname, 993));
  await assert.rejects(imapTarget("unlisted.example", 993));
  assert.equal(calls.length, 4);

  conventional = ["43.110.30.145"];
  assert.deepEqual(await imapTarget(hostname, 993), { host: "43.110.30.145", servername: hostname });
  assert.equal(calls.length, 4);
});

test("customer titles prioritize company, contact, then email and next steps cite actual evidence", () => {
  assert.equal(customerTitle(null, "desk@example.invalid", "Anna", "desk@example.invalid"), "Anna");
  assert.equal(
    customerTitle("Northbank Group", "desk@example.invalid", "Anna", "desk@example.invalid"),
    "Northbank Group",
  );
  assert.equal(customerTitle(null, "desk@example.invalid", null, "desk@example.invalid"), "desk@example.invalid");
  const last = "2025-01-01T15:45:00.000Z",
    now = Date.parse("2025-01-02T16:01:00.000Z");
  const row = { status: "跟进中", last };
  assert.equal(customerNextStep({ ...row, manual: "核对最近来信，确认下一步回复。" }, now), "2 天未联系");
  assert.equal(customerNextStep({ ...row, lastOutbound: last }, now), "等待客户回复（2 天）");
  assert.equal(customerNextStep({ ...row, lastOutbound: "2024-12-31T00:00:00.000Z" }, now), "2 天未联系");
  assert.equal(customerNextStep({ ...row, status: "待交接" }, now), "等待指定负责人");
  assert.equal(customerNextStep({ ...row, status: "待交接", handler: "已转给 SalesOne" }, now), "等待SalesOne确认接手");
  assert.equal(customerNextStep({ ...row, manual: "周四确认产线图纸" }, now), "周四确认产线图纸");
  assert.equal(customerNextStep({ ...row, appointment: "2025-01-02T16:22:00Z" }, now), "预约跟进 2025-01-03");
  assert.equal(customerNextStep({ ...row, last: null }, now), null);
  assert.equal(customerNextStep({ ...row, status: "已丢" }, now), null);
});

test("historical direct buyer wording admits plant projects and excludes supplier solicitations", () => {
  assert(historicalBuyerRequest("我方擬採購教學用輸送設備與夾具。", "設備洽詢"));
  assert(historicalBuyerRequest("Our plant intends to prototype test rigs. We would like to build a lab assembly station.", ""));
  assert(historicalBuyerRequest("For test kit Q7, can you submit your quotation to us?", "Welding fixtures"));
  assert(historicalBuyerRequest("Kindly offer me a price for the training rack.", "Training rack Q7"));
  assert(historicalBuyerRequest("We are setting up a miniature conveyor for a school lab.", ""));
  assert(!historicalBuyerRequest("We would like to offer our welding equipment. Please send us your RFQs.", ""));
  assert(!historicalBuyerRequest("We would like to establish a marketing partnership.", "Monthly newsletter"));
});

test("info forwards match the specific request and count 运营甲 only as sole recipient", async () => {
  const { matchOperatorForwards } = await import("../../../src/lib/customer-mail/operator-forwards.ts");
  const inquiry = { key:"one", peer:"buyer@example.invalid", at:"2026-11-01T00:00:00Z", originalSubject:"Plant RFQ", kind:"网站表单", need:"Please quote a floor conveyor for our assembly plant" };
  const other = {...inquiry,key:"two",need:"Please quote another line for aluminum welding"};
  const date = new Date("2026-11-02T00:00:00Z");
  const letter = { id:1n, sender:"info@example.invalid", occurredAt:date, subject:"Fw: Plant RFQ", text:"Emailbuyer@example.invalid"+"CompanyFactory Message "+inquiry.need, html:"" };
  const reptwo = {address:"reptwo@staff.example.invalid"}, operationsBox = {address:"operations-one@staff.example.invalid"};
  const run=(headers, list=[inquiry,other],change={})=>matchOperatorForwards(list,[{...letter,...change,recipients:headers}],new Set([reptwo.address,operationsBox.address]));
  assert.deepEqual(run({to:[reptwo,operationsBox]}).matches.get("one")[0].people,[reptwo.address]);
  const samePeer = {...inquiry, key:"direct", kind:"邮件询盘"};
  // The flattened Email...Company spelling belongs to the form only, even with a shared address.
  assert.deepEqual([...run({to:[reptwo]}, [samePeer,inquiry]).matches.keys()], ["one"]);
  assert.deepEqual([...run({to:[reptwo], inReplyTo:"<proof>"}, [{...samePeer, originalMessageId:"<proof>"},inquiry]).matches.keys()], ["direct"]);
  assert.deepEqual(run({to:[operationsBox]}).matches.get("one")[0].people,[operationsBox.address]);
  assert.deepEqual(run({to:[operationsBox],cc:[reptwo]}).matches.get("one")[0].people,[]);
  assert.deepEqual(run({to:[operationsBox],bcc:[reptwo]}).matches.get("one")[0].people,[]);
  assert.equal(run({to:[reptwo]}).matches.has("two"),false);
  assert.deepEqual(run({to:[operationsBox]},[inquiry],{subject:"转发：Plant RFQ"}).matches.get("one")[0].people,[operationsBox.address]);
  assert.deepEqual(run({to:[operationsBox],bccCount:1}).matches.get("one")[0].people,[]);
  assert.equal(run({to:[reptwo]},[inquiry,{...inquiry,key:"again"}]).uncertain.size,2);
  assert.equal(run({to:[reptwo]},[inquiry],{subject:"Re: Plant RFQ"}).matches.size,0);
  assert.equal(run({to:[reptwo]},[inquiry],{occurredAt:new Date("2026-10-01")}).matches.size,0);
});

test("a forward of a matching form proves the counted AI request, without assigning another project or an earlier mail", async () => {
  const { buyerQuoteForForward, retainForwardOriginal, matchOperatorForwards } = await import("../../../src/lib/customer-mail/operator-forwards.ts");
  const { collapseAiRepeats, requestFingerprint } = await import("../../../src/lib/customer-mail/inquiry-repeats.ts");
  const wording = "Our fixture batch number K42 requires forty mounting cradles before the September acceptance inspection.";
  const make = (peer, minute, kind, body) => {
    const item = { key: peer, at: `2022-05-17T06:0${minute}:00Z`, peer, kind, decidedBy: "ai", aiCustomer: "fixture buyer",
      originalSubject: kind === "网站表单" ? "Website inquiry" : "Project K42", originalMessageId: "<" + peer + ">",
      need: "中文询价摘要" };
    return { ...item, requestFingerprint: requestFingerprint(body), forwardOriginals: [{ ...item, quote: buyerQuoteForForward(body) }] };
  };
  const direct = make("direct@buyer.invalid", 0, "邮件询盘", wording);
  const form = make("forms@buyer.invalid", 1, "网站表单", wording);
  const other = make("other@buyer.invalid", 2, "网站表单", wording.replace("forty", "six"));
  const kept = collapseAiRepeats([other, form, direct], retainForwardOriginal);
  assert.deepEqual(kept.map(i => i.key), [direct.key, other.key]);
  assert.deepEqual(direct.forwardOriginals.map(o => o.peer), [direct.peer, form.peer]);
  const letter = { id: 9n, occurredAt: new Date("2022-05-17T06:05:00Z"), subject: "Fw: Website inquiry",
    sender: "operator@fixture.invalid", recipients: { to: [{address:"repone@staff.example.invalid"}], cc: [{address:"reptwo@staff.example.invalid"}] },
    text: form.peer + "\n> " + wording, html: "" };
  const run = (patch, rows = kept) => matchOperatorForwards(rows, [{ ...letter, ...patch }], new Set(["repone@staff.example.invalid", "reptwo@staff.example.invalid"]));
  assert.deepEqual(run({}).matches.get(direct.key).map(p => [p.id, p.people]), [["9", ["repone@staff.example.invalid"]]]);
  assert.equal(run({occurredAt: new Date("2022-05-17T06:00:30Z")}).matches.size, 0);
  assert.deepEqual([...run({text: other.peer + "\n" + wording.replace("forty", "six")}).matches.keys()], [other.key]);
  assert.equal(run({text: form.peer + "\n" + wording.replace("forty", "six")}).uncertain.has(direct.key), true);
  const ambiguous = run({}, [direct, { ...form, key: "separate-inquiry" }]);
  assert.equal(ambiguous.matches.size, 0);
  assert.equal(ambiguous.uncertain.size, 2);
  assert.equal(buyerQuoteForForward("x".repeat(180)), "");
  assert.equal(buyerQuoteForForward("Contact 〔略〕 for the specifications."), "");
});
