import {test} from "node:test";
import assert from "node:assert/strict";
import {receiptProof,receiptGroups} from "../../../src/lib/customer-mail/platform-receipt.ts";
import {reconcilePlatform} from "../../../src/lib/customer-mail/reviewed-inquiries.ts";

const sender="feedback@email.alibaba.com";
const html='<html><a href="https://message.alibaba.com/?crm_mtn_tracelog_log_id=12345678901&amp;crm_mtn_tracelog_task_id=1234567890123">Hi</a></html>';
const row={kind:"inbox",uid:3,mid:"<one@a.test>",subject:"New inquiry",at:new Date("2025-03-02T00:00Z"),
  to:[{address:"support@example.invalid"}],cc:[],html,text:"Hi",attachmentCount:0};
const proof=receiptProof(row,sender);
const decision={peer:"platform:alibaba",src:"inbox",accountId:"1",sourceId:"3",seal:"A",verdict:"inquiry",occurredAt:row.at.toISOString()};
const a={proof,decision,businessReceivedAt:"2025-03-02T00:01:00.000Z"};
const b={proof:receiptProof({...row,mid:"<other@b.test>",uid:9,html:html+"\n",text:""},sender),
  decision:{...decision,accountId:"3",sourceId:"9",seal:"B"},businessReceivedAt:"2025-03-01T23:59:00.000Z"};
const c={...b,pairedWith:"inbox/9",decision:{...b.decision,verdict:"uncertain",sourceId:"10",seal:"C"}};
test("cross-account notification requires original channel, complete HTML and both trace fields",()=>{
  assert.ok(proof?.key);assert.equal(proof.key,b.proof.key);
  for(const change of [{html:null},{html:html.repeat(300)},{uid:0},{mid:""},{kind:"sent"},{to:[]},{attachmentCount:1},
    {html:html.replace("log_id","log")},{html:html.replace("task_id","task")},{html:html.replace("</html>","&crm_mtn_tracelog_log_id=99999999999</html>")}])
    assert.equal(receiptProof({...row,...change},sender),undefined);
  assert.equal(receiptProof(row,"other@alibaba.com"),undefined);
  for(const change of [{subject:"another"},{to:[{address:"other@example.invalid"}]},{cc:[{address:"sales@example.invalid"}]},
    {at:new Date(+row.at+1000)},{html:html.replace("Hi","Please quote")},{html:html.replace("12345678901","22345678901")}])
    assert.notEqual(receiptProof({...row,...change},sender)?.key,proof.key);
});
test("one notice with distinct mailbox links uses first delivery without combining divergent text or ambiguous bindings",()=>{
  const [picked]=reconcilePlatform([a,b],new Map());
  assert.equal(picked.businessReceivedAt,b.businessReceivedAt);assert.deepEqual(picked.related,[b.decision]);
  const different={...b,proof:receiptProof({...row,text:"new purchase"},sender)};
  assert.equal(reconcilePlatform([a,different],new Map()).length,2);
  assert.equal(receiptGroups([a,b,b],x=>x.proof,x=>x.decision.accountId).length,3);
  assert.equal(receiptGroups([a,{...b,proof:undefined}],x=>x.proof,x=>x.decision.accountId).length,2);
});
test("a second mailbox cannot reinstate a disputed notice; single manual decision wins and manual disagreement stays visible",()=>{
  const conflicts=[];
  const merged=reconcilePlatform([a,c,b],new Map(),conflicts);
  assert.equal(merged.length,1);assert.equal(merged[0].decision.verdict,"uncertain");
  assert.equal(conflicts.length,1);assert.equal(conflicts[0].others.length,1);
  assert.equal(conflicts[0].at,b.businessReceivedAt);assert.equal(decision.verdict,"inquiry");
  for(const action of ["include","exclude"]){
    const [chosen]=reconcilePlatform([a,c,b],new Map([["C",{action}]]));
    assert.equal(chosen.decision.seal,"C");assert.equal(chosen.related.length,2);
  }
  const cases=[];
  assert.deepEqual(reconcilePlatform([a,c,b],new Map([["A",{action:"include"}],["B",{action:"exclude"}]]),cases),[]);
  assert.equal(cases[0].manual,true);
});
