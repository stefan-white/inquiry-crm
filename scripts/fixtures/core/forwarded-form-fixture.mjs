import assert from "node:assert/strict";
import { readDailyInquiries, readMorningInquiries } from "../../../src/lib/customer-mail/daily.ts";
import { readFollowupWork } from "../../../src/lib/customer-mail/followup-work.ts";
import { triageNewInquiries } from "../../../src/lib/customer-mail/inquiry-triage.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { recordDisposition } from "../../../src/lib/customer-mail/dispositions.ts";
import { importWhatsApp } from "../../import-reviewed-whatsapp.mjs";

export async function forwardedFormFixture({ owner, manager, individual, pub, rep, mail, archive, deposit, passed, db }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  const date = "2021-12-31";
  const nextDay = "2022-01-01";
  const title = "Fixture North Ridge｜工装采购";
  const buyerText = "The specification for batch K42 lists forty blue mounting cradles before the September acceptance inspection.";
  const incoming = (uid, from, subject, textContent, at) => ({
    ...mail(uid, from, pub, textContent, subject), textContent, receivedAt: new Date(at),
  });
  const direct = incoming(9321, "direct@fixture-northridge.invalid", "Mounting specifications", buyerText, date + "T15:12:00Z");
  const formText = "Email: form@fixture-northridge.invalid\nMessage: " + buyerText;
  const form = incoming(9322, pub.email, "New message from Fixture North Ridge", formText, date + "T16:14:00Z");
  const secondText = "The separate project R87 calls for a programmable robot arm with a vacuum gripper and a three metre reach.";
  const second = incoming(9324, direct.fromAddress, "Robot specifications", secondText, date + "T16:16:00Z");
  const sent = incoming(9323, pub.email, "Fw: " + form.subject, "-----Original Message-----\nFrom: " + pub.email +
    "\nSubject: " + form.subject + "\n\n" + formText, nextDay + "T00:17:00Z");
  await deposit(pub, [direct, form, second]);
  const original = await archive(pub, sent, "sent", rep.email);
  await deposit(rep, [{...sent, toAddress: [{address: rep.email}]}]);
  await syncOperations("increment", { pages: 500, work: 10000 });
  const start = new Date(date + "T00:00:00Z");
  const now = new Date(nextDay + "T02:00:00Z");
  const options = { since: start.toISOString(), now };
  const dry = await triageNewInquiries({ ...options, apply: false });
  const candidates = dry.owners.find(o => o.owner === String(owner.id)).list.filter(c =>
    [direct, form, second].some(m => c.at === m.receivedAt.toISOString()));
  assert.equal(candidates.length, 3);
  const classify = async (input) => ({ data: {verdict:"inquiry", confidence:0.99, title,
    need:input.subject === second.subject ? "独立机器人项目" : "采购工装，需要确认交期",
    reason:"fixture", next_step:"核实规格", company:null, country:null, product:null, quantity:null},
    usage:{input:10, output:5}, model:"fixture" });
  for (const candidate of candidates)
    await triageNewInquiries({ ...options, apply:true, onlyMkey:candidate.mkey, limit:1, classify });
  const day = await readDailyInquiries(manager, date);
  assert.equal(day.total, 1);
  const next = await readDailyInquiries(manager, nextDay, undefined, {year:"2022", now});
  assert.deepEqual(next.rows.map(i => i.need), ["独立机器人项目"]);
  assert.equal(day.rows[0].decidedBy, "ai");
  assert.equal(day.rows[0].forwardOriginals, undefined);
  const morning = await readMorningInquiries(manager, start, now);
  assert.ok(morning.items.every(item => !item.forwardOriginals));
  const query = {queue:"all", q:"采购工装"};
  const board = await readFollowupWork(manager, query, now);
  assert.equal(board.counts.all, 1);
  assert.equal(board.counts.missing, 0);
  assert.equal(board.counts.forwarded, 1);
  const [item] = board.items;
  assert.equal(item.status, "已找到转发");
  assert.equal(item.owner, "SalesOne");
  assert.equal(item.when, date);
  assert.equal(item.source, day.rows.find(i => i.need.includes("采购工装")).href);
  assert.deepEqual(item.transfers.map(p => p.id), [String(original.id)]);
  assert.ok(!JSON.stringify(item).includes(buyerText));
  // Text has priority when the MIME alternatives disagree. An HTML-only original still proves the same handoff.
  try {
    await db.mailFolderMessage.update({where:{id:original.id}, data:{text:"Unrelated plain-text message",html:"<pre>"+original.text+"</pre>"}});
    assert.equal((await readFollowupWork(manager, query, now)).items[0].transfers.length, 0);
    await db.mailFolderMessage.update({where:{id:original.id}, data:{text:""}});
    assert.deepEqual((await readFollowupWork(manager, query, now)).items[0].transfers, item.transfers);
  } finally {
    await db.mailFolderMessage.update({where:{id:original.id}, data:{text:original.text,html:original.html}});
  }
  const beforeSend = await readFollowupWork(manager, query, new Date(sent.receivedAt.getTime() - 1000));
  assert.equal(beforeSend.items[0].transfers.length, 0);
  assert.ok(!(await readFollowupWork(individual, query, now)).items.some(i => i.id === item.id));
  const robot = await readFollowupWork(manager, {queue:"all", q:"独立机器人项目"}, now);
  assert.equal(robot.items.length, 1);
  assert.equal(robot.items[0].transfers.length, 0);
  const earlier = new Date(+direct.receivedAt - 3600000).toISOString();
  const chat = {key:"WA-"+"b".repeat(28), title:"Fixture cross-channel cradles", contact:"North Ridge", company:"",
    country:"",phones:[],email:"",customer:null,first:earlier,last:earlier,
    review:{mailStatus:"已核到客户直接来信",need:"Earlier fixture chat",next:"",note:"",historical:false,
      proofs:[],firstOther:null,messageIds:[],originals:["Earlier chat about the cradles."],matches:[{key:item.id,at:direct.receivedAt.toISOString()}]}};
  await recordDisposition(owner.id, item, "verify", "Existing operator decision", 0);
  const [customer] = await importWhatsApp(owner.id,[chat],true);
  try {
    const merged = await readFollowupWork(manager,{queue:"all",q:chat.title},now);
    assert.equal(merged.items.length,1);
    const [kept] = merged.items;
    assert.equal(kept.id,item.id);
    assert.equal(kept.owner,"SalesOne");
    assert.equal(kept.receivedVia,"WhatsApp");
    assert.equal(kept.disposition.note,"Existing operator decision");
    assert.equal(kept.source,item.source);
    assert.deepEqual(kept.transfers.map(p=>p.id),[String(original.id)]);
    assert.match(kept.whatsappHref,/#whatsapp-\d+$/);
  } finally {
    await db.followupDisposition.deleteMany({where:{ownerId:owner.id,inquiryKey:item.id}});
    const customerId=BigInt(customer);
    await db.customerActivity.deleteMany({where:{customerId}});
    await db.customerContact.deleteMany({where:{customerId}});
    await db.lead.deleteMany({where:{leadNo:chat.key}});
    await db.customer.delete({where:{id:customerId}});
  }
  passed("AI mail and a form across New Year count once, a second project counts separately, and an earlier WhatsApp chat retains the forward and operator review");
  return { search:query.q, sentHref:"/dashboard/mail/archive?id=" + original.id, subject:sent.subject };
}
