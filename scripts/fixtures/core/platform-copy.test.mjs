import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcilePlatform, decisionsForView } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";

const d={src:"inbox",accountId:"3",sourceId:"20",verdict:"inquiry",peer:"platform:alibaba",
  occurredAt:"2025-03-27T10:00:00Z",seal:"one",mkey:"key1",need:"Conveyor"};
const a={decision:d},b={decision:{...d,sourceId:"10",seal:"two",mkey:"key2"},pairedWith:"inbox/20"};
const empty=new Map();
test("platform duplicate resolution needs verified same-account originals and retains the selected original seal",()=>{
  for(const pair of [[a,b],[b,a]])assert.deepEqual(reconcilePlatform(pair,empty),[a]);
  for(const other of [{...b,pairedWith:undefined},{...b,pairedWith:"inbox/8"},
    {...b,decision:{...b.decision,peer:"platform:made-in-china"}},
    {...b,decision:{...b.decision,accountId:"2"}}])
    assert.equal(reconcilePlatform([a,other],empty).length,2);
  assert.deepEqual(reconcilePlatform([b],empty),[b]);
});
test("platform conflicts yield a single review and no confirmed count before manual resolution",()=>{
  const negative={...b,decision:{...b.decision,verdict:"not_inquiry"}};
  const cases=[];
  const result=reconcilePlatform([a,negative],empty,cases).map(x=>x.decision);
  assert.equal(cases.length,1);assert.equal(result.length,1);assert.equal(result[0].verdict,"uncertain");
  assert.equal(a.decision.verdict,"inquiry");assert.equal(negative.decision.verdict,"not_inquiry");
  assert.equal(decisionsForView(empty,result,"inquiries").length,0);
  assert.equal(decisionsForView(empty,result,"followups","platform").length,1);
  for(const action of ["include","exclude"]){
    const mail=new Map([["two",{action}]]);
    const chosen=reconcilePlatform([a,negative],mail);
    assert.deepEqual(chosen,[negative]);
    assert.equal(decisionsForView(mail,chosen.map(x=>x.decision),"inquiries").length,action==="include"?1:0);
  }
  const conflict=new Map([["one",{action:"include"}],["two",{action:"exclude"}]]);
  assert.deepEqual(reconcilePlatform([a,b],conflict,cases),[]);
  assert.equal(cases[1].manual,true);
});
