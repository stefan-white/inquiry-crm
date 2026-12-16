import { test } from "node:test";
import assert from "node:assert/strict";
import { backfillReplyHeaders, inspectReply } from "../../backfill-reply-headers.mjs";
import { createHash } from "node:crypto";

const at = new Date("2026-12-10T22:00:00Z");
const mid = "<child@buyer.test>", parent = "<customer@buyer.test>";
const to = [{address:"sales@company.test"}];
const box = {id:1n, userId:3n, archiveGeneration:1, connectionVersion:3, uidValidity:8n};
const row = { id:5n, uid:3, messageId:mid, kind:"inbox", folder:"INBOX", validity:8n,
  folderKey:createHash("sha256").update("INBOX").digest("hex"), subject:"Order",
  sender:"someone@buyer.test", recipients:{ to, cc:[] }, occurredAt:at, mailboxAt:at };
const header = value => Buffer.from("Message-ID: "+mid+"\r\n"+value+"\r\n");
const message = { uid:3, headers:header("In-Reply-To:\r\n "+parent), internalDate:at,
  envelope:{ messageId:mid, from:[{address:row.sender}], to, date:at, subject:row.subject, inReplyTo:parent } };
test("reply evidence requires one raw direct header, an agreeing envelope and exact source",()=>{
  assert.deepEqual(inspectReply(row,message),{status:"verified",parent});
  for(const patch of [{uid:2},{headers:null},{internalDate:new Date(1)}])
    assert.equal(inspectReply(row,{...message,...patch}).status,"source_pending");
  for(const patch of [{from:to},{subject:"other"},{date:new Date(1)},{to:[]},{cc:to},{messageId:parent}])
    assert.equal(inspectReply(row,{...message,envelope:{...message.envelope,...patch}}).status,"source_pending");
  assert.equal(inspectReply({...row,kind:"sent"},{...message,envelope:{...message.envelope,bcc:to}}).status,"source_pending");
});
test("missing headers, repeated parent fields, self-links, and conflicts never invent a direct reply",()=>{
  for(const field of ["", "In-Reply-To: "+parent+"\r\nIn-Reply-To: "+parent, "In-Reply-To: "+parent+" "+mid,
    "In-Reply-To: <wrong@buyer.test>", "References: "+parent, "Message-ID: "+mid+"\r\nIn-Reply-To: "+parent])
    assert.equal(inspectReply(row,{...message,headers:header(field)}).status,"header_conflict");
  const changed=r=>({...row,recipients:{...row.recipients,...r}});
  assert.equal(inspectReply(changed({threadReply:false}),message).status,"header_conflict");
  assert.equal(inspectReply(changed({inReplyTo:mid}),message).status,"header_conflict");
  assert.equal(inspectReply(changed({inReplyTo:parent}),message).status,"unchanged");
  assert.equal(inspectReply(row,{...message,headers:header("In-Reply-To: "+mid),
    envelope:{...message.envelope,inReplyTo:mid}}).status,"header_conflict");
  assert.equal(inspectReply(row,{...message,headers:header(""),envelope:{...message.envelope,inReplyTo:undefined}}).status,"no_direct_header");
});
test("inspection is read only by default, enforces UID scope and releases the IMAP lock",async()=>{
  const db={mailFolderMessage:{findMany:async()=>[row]}};
  let released=0;
  const c={mailbox:{path:"INBOX",readOnly:true,uidValidity:8n},
    getMailboxLock:async(path,options)=>{assert.equal(path,"INBOX");assert.deepEqual(options,{readOnly:true});
      return {release:()=>released++}},
    fetchAll:async(uids,query,opts)=>{assert.deepEqual(uids,[3]);assert.deepEqual(opts,{uid:true});
      assert.deepEqual(query,{uid:true,envelope:true,internalDate:true,headers:["message-id","in-reply-to"]});return [message]}};
  const check=(ids=[5n])=>backfillReplyHeaders(db,c,box,ids);
  for(const ids of [[],[5n,5n],Array.from({length:25},(_,i)=>BigInt(i+1))]) await assert.rejects(check(ids),/scope/);
  assert.deepEqual(await check(),[{id:"5",status:"verified"}]);
  c.fetchAll=async()=>[message,message];
  assert.equal((await check())[0].status,"source_pending");
  c.fetchAll=async()=>{c.mailbox.uidValidity=9n;return [message]};
  await assert.rejects(check(),/folder_changed/);
  c.mailbox.uidValidity=8n;c.mailbox.readOnly=false;
  await assert.rejects(check(),/folder_changed/);
  assert.equal(released,4);
});
