import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import { verifyMirrorBatch } from "../../archive-mirror-evidence.mjs";

const digest = s=>createHash("sha256").update(s).digest("hex");
const pair = {
  personalId:1n,managedId:2n,account:3n,keeper:4n,mailbox:"rep@staff.invalid",validity:8n,uid:229n,
  sender:"buyer@test.invalid",toList:'[{"address":"rep@staff.invalid"}]',ccList:"[]",
  subject:"A pump",occurredAt:new Date("2026-01-01T00:00:00Z"),messageId:"<buyer@test.invalid>",
  personalText:digest("a pump"),managedText:digest("a \npump"),personalHtml:digest(""),managedHtml:digest(""),
  bindingDigest:digest("bindings"),
};
const raw=Buffer.from("From: buyer@test.invalid\r\nTo: rep@staff.invalid\r\nSubject: A pump\r\nMessage-ID: <buyer@test.invalid>\r\nDate: Thu, 1 Jan 2026 00:00:00 +0000\r\nContent-Type: text/plain; format=flowed\r\n\r\na \r\npump");
function transport(change=()=>{}){
  const seen=[];
  return {seen,get:async id=>({
    mailbox:{path:"INBOX",readOnly:true,uidValidity:8n},
    async getMailboxLock(path,options){
      assert.equal(path,"INBOX");assert.deepEqual(options,{readOnly:true});seen.push(id);
      return {release(){seen.push(-id)}};
    },
    async fetchOne(uid,query,options){
      assert.equal(uid,"229");assert.equal(options.uid,true);
      const output={uid:229,source:raw,size:raw.length,bodyStructure:{type:"text/plain",parameters:{format:"flowed"}},
        bodyParts:new Map([["1",Buffer.from("a \r\npump")]])};
      change(id,query,output,this);
      return output;
    },
  })};
}
test("both inboxes independently reproduce their historical rendering from one original",async()=>{
  const {seen,get}=transport();
  const result=await verifyMirrorBatch([pair],get);
  assert.deepEqual(seen,[3n,-3n,4n,-4n]);
  assert.deepEqual(result,{pending:[],verified:[{personalId:1n,managedId:2n,bindingDigest:pair.bindingDigest,sourceDigest:digest(raw)}]});
  await assert.rejects(verifyMirrorBatch([pair,pair],get),/scope/);
  await assert.rejects(verifyMirrorBatch([{...pair,keeper:3n}],get),/scope/);
});
test("rendering, headers, raw bytes, UIDVALIDITY, size and read-only lock all fail closed",async()=>{
  for(const change of [
    (id,q,out)=>{if(id===4n)out.source=Buffer.from(raw.toString().replace("pump","bump"))},
    (id,q,out)=>{if(q.bodyParts)out.bodyParts.clear()},
    (id,q,out)=>{if(q.bodyParts)out.bodyParts.set("1",Buffer.from("b"))},
    (id,q,out)=>{out.uid++},
    (id,q,out,client)=>{client.mailbox.uidValidity++},
    (id,q,out,client)=>{client.mailbox.readOnly=false},
    (id,q,out)=>{out.size=16*1024*1024},
  ]){
    const {seen,get}=transport(change);
    const r=await verifyMirrorBatch([pair],get);
    assert.equal(r.verified.length,0);assert.equal(r.pending.length,1);
    assert.equal(seen.reduce((a,b)=>a+b),0n);
  }
  for(const fields of [{sender:"x@other.invalid"},{toList:"[]"},{ccList:pair.toList},{personalHtml:digest("<img>")},
    {managedHtml:digest("<img>")},{subject:"other"},{messageId:"<different@test.invalid>"}])
    assert.equal((await verifyMirrorBatch([{...pair,...fields}],transport().get)).verified.length,0);
});
