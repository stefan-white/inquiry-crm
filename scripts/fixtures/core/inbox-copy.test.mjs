import { test } from "node:test";
import assert from "node:assert/strict";
import { sameRecipients, inboxCopies } from "../../../src/lib/customer-mail/inbox-copy.ts";

test("legacy copy matching keeps recipient roles, multiplicity and malformed lists separate",()=>{
  const a={address:"a@example.invalid"}, b={address:"B@example.invalid"};
  const data={leftTo:[a,b],rightTo:JSON.stringify([b,a]),leftCc:"[]",rightCc:[],recipients:{to:[a,b],cc:[]}};
  assert.ok(sameRecipients(data));
  for(const change of [{leftTo:"["},{leftTo:[a,a]},{rightCc:[b]},{rightTo:[{group:[a]},b]},
    {recipients:{to:[a,b],cc:[],bcc:[a]}},{leftCc:null},{recipients:null}])
    assert.equal(sameRecipients({...data,...change}),false);
});

test("ordinary, generated, malformed and spam identifiers cannot select a legacy twin",async()=>{
  const sql={query(){assert.fail("unexpected alias lookup")}};
  const sample={box:"1",id:"3",uid:44,state:"eligible",mid:"<1234567890123456789>"};
  const cases=["<a@outside.invalid>","<generated-123>","<123>","1234567890123456789","<<1234567890123456789>>"];
  const hits=await inboxCopies(sql,[...cases.map(mid=>({...sample,mid})),{...sample,uid:0},{...sample,state:"spam"}]);
  assert.equal(hits.size,0);
});
