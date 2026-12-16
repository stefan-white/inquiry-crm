import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {counterpartPlan,receivedDigest} from "../../verified-counterpart.mjs";
const box={id:1n,userId:2n,status:1,archiveGeneration:0,uidValidity:8n,email:"agent@example.invalid"};
const other={...box,id:3n,userId:4n};
const row={id:12n,accountId:1n,userId:2n,uid:101,fromAddress:"client@outside.invalid",messageId:"<one@client.invalid>",subject:"Schedule",
  receivedAt:new Date("2026-09-10T08:10Z"),toAddress:[{address:box.email}],ccAddress:[],textContent:"Request",htmlContent:""};
const donor={id:15n,accountId:3n,userId:4n,uid:101,validity:8n,kind:"inbox",folder:"INBOX",version:0,
  folderKey:createHash("sha256").update("INBOX").digest("hex"),sender:row.fromAddress,messageId:row.messageId,
  subject:row.subject,occurredAt:row.receivedAt,recipients:{to:row.toAddress,cc:[]},text:"Request",html:""};
const proof={verified:true,rawHash:"a".repeat(64),previousHash:"a".repeat(64),kind:"trash",attachments:0,parent:false,refs:false,rowHash:receivedDigest(row)};
test("a verified secondary copy cannot supply a new INBOX delivery date, owner or UID",()=>{
 const plan=counterpartPlan(row,box,donor,other,{...proof,internalDate:new Date(),uid:501});
 assert.equal(plan.uid,101);assert.equal(plan.mailboxAt,null);assert.equal(plan.userId,2n);
 assert.equal(plan.accountId,1n);assert.equal(plan.dateHeader,null);
});
test("require matching archived INBOX and current binding plus independent non-INBOX evidence",()=>{
 for(const patch of [{userId:2n},{uid:102},{validity:9n},{kind:"trash"},{version:1},{folder:"custom"},{text:"other"},
   {messageId:"other"},{sender:"different"},{recipients:{...donor.recipients,bccCount:1}},{mailboxAt:new Date()}])
   assert.throws(()=>counterpartPlan(row,box,{...donor,...patch},other,proof));
 for(const patch of [{parent:true},{attachments:1},{refs:true},{rawHash:"b".repeat(64)},{verified:false},{rowHash:""},{kind:"sent"}])
   assert.throws(()=>counterpartPlan(row,box,donor,other,{...proof,...patch}));
 for(const patch of [{status:0},{email:"different@site.invalid"},{uidValidity:41n},{deletedAt:new Date()}])
   assert.throws(()=>counterpartPlan(row,box,donor,{...other,...patch},proof));
});
