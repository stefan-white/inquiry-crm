import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {verifyInboxSource,restoreVerifiedInbox} from "../../verified-inbox-recovery.mjs";

const date=new Date("2026-12-11T00:19:08Z"),internalDate=new Date(+date+93000);
const to=[{name:"",address:"agent@example.invalid"}];
const row={userId:1n,accountId:3n,uid:13,validity:7n,generation:0,receivedAt:date,messageId:"<one@outside.invalid>",
  fromAddress:"buyer@outside.invalid",subject:"RFQ 475",toAddress:to,ccAddress:[],textContent:"Confirm delivery."};
function mail({mid=row.messageId,toLine=to[0].address,subject=row.subject,time="Fri, 11 Dec 2026 08:19:08 +0800"}={}){
  const lines=["From: "+row.fromAddress,"To: "+toLine,"Message-ID: "+mid];
  if(subject!==null)lines.push("Subject: "+subject);
  if(time!==null)lines.push("Date: "+time);
  const source=Buffer.from([...lines,"",row.textContent].join("\r\n"));
  return {source,uid:13,size:source.length,account:3,validity:"7",readOnly:true,folder:"INBOX",internalDate,
    envelope:{date:time===null?null:date,subject,messageId:mid,to,from:[{address:row.fromAddress}]}};
}
test("only envelope trailing spaces may differ from the exact stored and parsed subject",async()=>{
  const p=mail();
  p.envelope.subject+=" ";
  const accepted=await verifyInboxSource(row,p);
  assert.equal(accepted.data.subject,row.subject);
  for(const subject of [" RFQ 475","RFQ  475","RFQ 476","RFQ 475\nInjected"]){
    p.envelope.subject=subject;
    await assert.rejects(verifyInboxSource(row,p),/envelope/);
  }
  const empty=await verifyInboxSource({...row,subject:"(无主题)"},mail({subject:null}));
  assert.equal(empty.data.subject,"(无主题)");
});
test("only known legacy Message-ID wrappers are admitted and a second record blocks recovery",async()=>{
  const mid="<01234567-1234-1234-abcd-0123456789ef-0>";
  const m={...row,messageId:mid},p=mail({mid});
  p.envelope.messageId=mid.slice(1,-1);
  assert.equal((await verifyInboxSource(m,p)).data.messageId,mid);
  p.envelope.messageId="01234567-1234-1234-abcd-0123456789ef-1";
  await assert.rejects(verifyInboxSource(m,p),/envelope/);
  const normal=mail();
  normal.envelope.messageId=row.messageId.slice(1,-1);
  await assert.rejects(verifyInboxSource(row,normal),/envelope/);
  const db={mailAccount:{findFirst:async()=>({userId:1n,uidValidity:7n,archiveGeneration:0})},
    mailMessage:{findFirst:async()=>m,count:async()=>1}};
  await assert.rejects(restoreVerifiedInbox(db,[{id:5n,accountId:3n}],async()=>p),/ambiguous_alias/);
});
test("an explicit empty group preserves the exact label and cannot hide members or a second recipient",async()=>{
  const p=mail({toLine:"Unlisted:;"});
  p.envelope.to=[];
  const m={...row,toAddress:[{name:"Unlisted",address:""}]};
  assert.deepEqual((await verifyInboxSource(m,p)).data.recipients.to,m.toAddress);
  await assert.rejects(verifyInboxSource({...m,toAddress:[{name:"Other",address:""}]},p));
  for(const toLine of ["Unlisted:buyer@outside.invalid;","Unlisted:;, second@outside.invalid"]){
    const other=mail({toLine});other.envelope.to=[];
    await assert.rejects(verifyInboxSource(m,other));
  }
  p.envelope.to=to;
  await assert.rejects(verifyInboxSource(m,p));
});
test("missing sender Date needs two matching reads, preserves null and uses server arrival only",async()=>{
  const p=mail({time:null});
  await assert.rejects(verifyInboxSource(row,p));
  p.repeatDigest=createHash("sha256").update(p.source).digest("hex");
  p.repeatInternalDate=+internalDate;
  const {data}=await verifyInboxSource(row,p);
  assert.equal(data.dateHeader,null);
  assert.equal(+data.occurredAt,+internalDate);
  assert.equal(+data.mailboxAt,+internalDate);
  assert.notEqual(+data.occurredAt,+row.receivedAt);
  for(const change of [{repeatDigest:"bad"},{repeatInternalDate:+date},{envelope:{...p.envelope,date}}])
    await assert.rejects(verifyInboxSource(row,{...p,...change}));
  await assert.rejects(verifyInboxSource({...row,dateHeader:"missing"},p));
  const bad=mail({time:"not a date"});
  bad.envelope.date=null;bad.repeatDigest=createHash("sha256").update(bad.source).digest("hex");bad.repeatInternalDate=+internalDate;
  await assert.rejects(verifyInboxSource(row,bad));
});
