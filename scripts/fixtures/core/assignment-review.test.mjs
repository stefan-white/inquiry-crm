import test from "node:test";
import assert from "node:assert/strict";
import { prepareAssignment, assignmentAdvice } from "../../../src/lib/customer-mail/assignment-review.ts";
import { modelFor } from "../../../src/lib/ai-model.ts";

const sender = "buyer@example.org";
const row = { id: 8n, sourceOwner: 2n, generation: 1, box: 9n, archived: 33n, original: null,
  websiteId: null, sender, peer: sender, receivedAt: new Date("2026-12-12"), subject: "Assembly Plant in Senegal",
  content: "Please quote the conveyor.", isReply: 0, html: null, basis: "运营公共收件" };
const source = prepareAssignment(row);
const result = { action:"核对节拍", priority:"优先跟进", product:"输送线", customer:"汽车厂",
  siteQuote:row.subject, siteCountry:"Senegal", clarify:"产能？", evidence:"", truncated:false };
const record = { key: source.key, result, attempts: 1, at: Date.now(), retryAt: 0, model: modelFor.mail_review };
const routing = { buyers:[], sellers:[{id:4n,name:"销售甲",email:"seller@example.org"}],
  territories:new Map([["SN",new Set(["seller@example.org"])]]) };

test("assignment reviews bind exact originals and do not follow a shared buyer to another task", () => {
  for (const change of [{ id:9n },{ sourceOwner:7n },{ generation:3 },{ box:2n },{ archived:2n },
    { subject:"Changed" },{content:"Updated quantity"},{peer:"new@example.org"},{websiteId:1n}]) {
    const updated=prepareAssignment({...row,...change});
    assert.notEqual(updated.key,source.key);
    assert.equal(assignmentAdvice(updated,record,routing).product,undefined);
  }
  const html = prepareAssignment({...row,content:null,html:"<p>Quote 10 sets</p>"});
  assert.equal(html.body,"Quote 10 sets");
  assert(!prepareAssignment({...row,content:"123 data:image/png;base64,YWJjZA=="}).body.includes("YWJjZA"));
});

test("stored assessments use current active territories and do not recommend a seller for promotions or quoted history", () => {
  assert.equal(assignmentAdvice(source,record,routing).assignment.name,"销售甲");
  assert.equal(assignmentAdvice(source,record,{...routing,sellers:[]}).assignment.name,"运营核实");
  assert.equal(assignmentAdvice(source,{...record,result:{...result,priority:"非采购"}},routing).assignment.name,"无需分配");
  assert.equal(assignmentAdvice({...source,direct:false},record,routing).assignment.name,"运营核实");
  assert.equal(assignmentAdvice(source,null,routing).status,"等待后台审查");
});

test("automatic assignment worker skips completed, empty and cooling-down mail and retries failed calls", async () => {
  process.env.DATABASE_URL ??= "mysql://fake:fake@localhost:3306/crm_test_control";
  const { reviewOne }=await import("../../../src/lib/customer-mail/assignment-worker.ts");
  let calls=0;
  const assess=async()=>{ calls++;return result; };
  assert.equal(await reviewOne(source,record,assess),null);
  assert.equal(await reviewOne({...source,body:""},null,assess),null);
  const failed=await reviewOne(source,null,async()=>{throw Error("unavailable");},1000);
  assert.equal(failed.result,null);
  assert.equal(await reviewOne(source,failed,assess,2000),null);
  assert.equal(calls,0);
  const recovered=await reviewOne(source,failed,assess,failed.retryAt);
  assert.equal(recovered.result.product,"输送线");
  assert.equal(calls,1);
  assert.equal(await reviewOne(source,recovered,assess),null);
  assert.equal(calls,1);
});
