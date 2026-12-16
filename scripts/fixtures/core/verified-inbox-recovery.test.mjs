import assert from "node:assert/strict";
import {test} from "node:test";
import {verifyInboxSource,restoreVerifiedInbox} from "../../verified-inbox-recovery.mjs";

const recipient={address:"agent@example.invalid",name:""};
const mid="<one@outside.invalid>";
const source=Buffer.from(["From: buyer@outside.invalid","To: agent@example.invalid","Subject: RFQ 224",
  "Message-ID: "+mid,"Date: Fri, 11 Dec 2026 08:19:08 +0800","Content-Type: text/plain; charset=utf-8","","One conveyor."].join("\r\n"));
const date=new Date("2026-12-11T00:19:08Z");
const row={id:17n,userId:1n,accountId:3n,uid:11,validity:4n,messageId:mid,subject:"RFQ 224",fromAddress:"buyer@outside.invalid",
  receivedAt:date,toAddress:[recipient],ccAddress:[],textContent:"One conveyor.",htmlContent:"",generation:0};
const packet={uid:11,validity:"4",account:3,folder:"INBOX",readOnly:true,size:source.length,source,internalDate:new Date(+date+5000),
  envelope:{messageId:mid,date,subject:row.subject,from:[{address:row.fromAddress}],to:[recipient],cc:[]}};

test("archive repair verifies the selected source without advancing the collection cursor",async()=>{
  const {data,digest}=await verifyInboxSource(row,packet);
  assert.equal(digest.length,64);
  assert.equal(data.folder,"INBOX");assert.equal(+data.mailboxAt,+date+5000);assert.equal(+data.occurredAt,+date);
  assert.equal(data.dateHeader,"Fri, 11 Dec 2026 08:19:08 +0800");
  assert.equal(data.attachmentCount,0);assert.equal(data.recipients.threadReply,false);
  for(const change of [{uid:10},{folder:"Trash"},{validity:"2"},{account:4},{readOnly:false},{size:source.length-2},
    {internalDate:null},{envelope:{...packet.envelope,inReplyTo:"<other@example.invalid>"}},
    {envelope:{...packet.envelope,to:[{address:"wrong@example.invalid"}]}}])
    await assert.rejects(verifyInboxSource(row,{...packet,...change}));
  for(const change of [{fromAddress:"other@example.invalid"},{textContent:"Different"},{htmlContent:"extra"},
    {messageId:mid.slice(1,-1)},{subject:"RFQ"},{receivedAt:new Date(+date+1000)},{isThreadReply:true},
    {toAddress:[]},{ccAddress:[recipient]},{attachmentCount:2}])
    await assert.rejects(verifyInboxSource({...row,...change},packet));
  const extra=Buffer.from(source.toString().replace("Subject:","Subject: RFQ 224\r\nSubject:"));
  await assert.rejects(verifyInboxSource(row,{...packet,source:extra,size:extra.length}));
});

test("missing inbox recovery rejects an unbounded batch, duplicate key and stale binding before storing any archive",async()=>{
  const item={id:row.id,accountId:row.accountId};
  for(const scope of [[],[item,item],Array(21).fill(item)])await assert.rejects(restoreVerifiedInbox({},scope),/scope/);
  let version=0;
  const db={mailAccount:{findFirst:async()=>({userId:row.userId,uidValidity:row.validity,archiveGeneration:0,connectionVersion:version++,email:recipient.address})},
    mailMessage:{findFirst:async()=>row,count:async()=>1},$queryRaw:async()=>[], $transaction:async work=>work(db)};
  await assert.rejects(restoreVerifiedInbox(db,[item],async()=>packet),/changed/);
  db.mailMessage.count=async()=>2;
  await assert.rejects(restoreVerifiedInbox(db,[item],async()=>packet),/ambiguous_uid/);
});
