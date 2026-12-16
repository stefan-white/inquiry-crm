import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash,randomBytes} from "node:crypto";
import {readLargeInbox,standardLimit,recoveryLimit} from "../../inbox-range-source.mjs";
import {verifyInboxSource} from "../../verified-inbox-recovery.mjs";

const expected={account:2,uid:19,validity:"77",size:standardLimit+850,messageId:"<one@outside.invalid>"};
const raw=randomBytes(expected.size),trailing=Buffer.concat([raw,Buffer.from("\r\n")]);
function server(data=raw,alter=()=>{}){
  const mailbox={readOnly:true,path:"INBOX",uidValidity:77n};
  let step=0;
  return {mailbox,async fetchOne(uid,query,options){
    assert.equal(uid,"19");
    assert.deepEqual(options,{uid:true});
    const result={uid:19,size:raw.length,internalDate:new Date(10000)};
    if(query.source){
      const {start,maxLength}=query.source;
      assert.ok(maxLength<=4*1024*1024+3);
      result.source=data.subarray(start,start+maxLength);
    }else result.envelope={messageId:expected.messageId};
    alter(++step,result,mailbox);
    return result;
  }};
}
test("large inbox repair checks exact source bytes across overlapping ranges, including provider CRLF",async()=>{
  for(const bytes of [raw,trailing]){
    const mail=await readLargeInbox(server(bytes),expected);
    assert.equal(mail.parts,2);
    assert.ok(mail.source.equals(bytes));
    assert.equal(mail.sourceDigest,createHash("sha256").update(bytes).digest("hex"));
    mail.source[0]^=1;
    const row={accountId:2n,validity:77n,uid:19};
    await assert.rejects(verifyInboxSource(row,mail),/source_size/);
    await assert.rejects(verifyInboxSource(row,{...mail,source:bytes,parts:1}),/source_size/);
  }
});
test("large recovery rejects truncated ranges, shifted origins and extra non-CRLF bytes",async()=>{
  for(const data of [raw.subarray(0,-1),Buffer.concat([raw,Buffer.from("xx")]),Buffer.concat([trailing,Buffer.from("x")])])
    await assert.rejects(readLargeInbox(server(data),expected),/range_length/);
  await assert.rejects(readLargeInbox(server(raw,(n,p)=>{
    if(n===3)p.source=raw.subarray(0,p.source.length);
  }),expected),/range_overlap/);
});
test("large recovery rejects unbounded size, writable selection and mid-read changes",async()=>{
  for(const size of [0,standardLimit,recoveryLimit+1,NaN])
    await assert.rejects(readLargeInbox(server(),{...expected,size}),/range_scope/);
  const live=server();live.mailbox.readOnly=false;
  await assert.rejects(readLargeInbox(live,expected),/range_binding/);
  for(const patch of [{path:"Sent"},{uidValidity:78n},{readOnly:false}])
    await assert.rejects(readLargeInbox(server(raw,(n,p,box)=>{if(n===2)Object.assign(box,patch)}),expected),/range_binding/);
  for(const patch of [{uid:21},{size:800},{internalDate:new Date(20000)},{source:null}])
    await assert.rejects(readLargeInbox(server(raw,(n,p)=>{if(n===3)Object.assign(p,patch)}),expected),/range_/);
  await assert.rejects(readLargeInbox(server(raw,(n,p)=>{if(n===4)p.envelope.subject="changed"}),expected),/range_changed/);
});
