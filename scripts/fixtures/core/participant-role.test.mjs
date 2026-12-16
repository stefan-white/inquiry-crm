import test from "node:test";
import assert from "node:assert/strict";
import { ccOnlyHeader, directBuyerEnvelope, matchesUnprefixedReply, participation } from "../../../src/lib/customer-mail/participant-role.ts";
import { forwardRecipientRoles } from "../../../src/lib/customer-mail/operator-forwards.ts";

const primary="lead@sales.invalid", copy="helper@sales.invalid", buyer="contact@buyer.invalid";
const addr=address=>({address});
const company=new Set(["info@company.invalid"]);
test("participant views distinguish the single primary, notified salespeople and shared To without assigning by reply",()=>{
  const headers={to:[addr(primary)],cc:[addr(copy)]};
  assert.equal(participation(headers,primary).role,"primary");
  assert.equal(participation(headers,copy).role,"copy");
  assert.equal(participation(headers,buyer),null);
  assert.deepEqual(forwardRecipientRoles(headers),{primary,notified:[copy]});
  const shared={to:[addr(primary),addr(copy)],cc:[]};
  assert.equal(participation(shared,copy).role,"multiple");
  assert.equal(participation(shared,primary).role,"multiple");
  assert.equal(forwardRecipientRoles(shared).primary,null);
  assert.equal(participation(shared,copy).key,participation({to:JSON.stringify([...shared.to].reverse())},copy).key);
  for(const bad of [{to:[],cc:[addr(copy)]},{to:[addr(copy),null]},{to:[addr(copy),addr(copy)]},
    {to:[addr(copy)],cc:[addr(copy)]},{to:"["},{to:[addr(copy)],cc:["invalid"]}])assert.equal(participation(bad,copy),null);
});
test("external reply requires buyer in To and allows only verified public mailboxes alongside",()=>{
  const valid={to:[addr(buyer),addr("INFO@COMPANY.INVALID")],bccCount:0};
  assert.equal(directBuyerEnvelope(valid,buyer,company),true);
  for(const item of [{...valid,bccCount:1},{...valid,bcc:[addr(copy)]},{...valid,bccCount:"no"},
    {to:[addr(primary)],cc:[addr(buyer)]},{to:[addr(buyer),addr(copy)]},{to:[addr(buyer),addr(buyer)]},
    {to:[addr(buyer),null]},{to:[addr("info@company.invalid")]}])assert.equal(directBuyerEnvelope(item,buyer,company),false);
});
test("flattened From with Cc keeps the actual author distinct and requires the full header",()=>{
  const text="---- Forwarded Message ----\nFromName<contact@buyer.invalid>Date8/28/2026 05:55CcHelper<helper@buyer.invalid>SubjectQuote Request\n"+"Hello buyer ".repeat(20);
  assert.equal(ccOnlyHeader("Fw: Quote Request",text).peer,buyer);
  for(const value of [text.replace("From","To"),text.replace("Date",""),text.replace("helper@buyer.invalid",buyer),
    text.replace("Cc","To"),text.replace("contact@buyer.invalid","info@staff.example.invalid"),text.replace("Quote","Wrong")])
    assert.equal(ccOnlyHeader("Fw: Quote Request",value),null);
});
test("a missing reply prefix still requires exact subject, substantial quoted request and fresh content",()=>{
  const title="Request for chassis assembly", quote="Our company requests a chassis assembly line. ".repeat(4);
  const fresh="Our team can supply the requested equipment and attached the specifications.";
  const matches=(subject,text)=>matchesUnprefixedReply("转发："+title,quote,subject,text);
  assert.equal(matches(" "+title,fresh+"\n>"+quote),true);
  assert.equal(matches("Other request",fresh+quote),false);
  assert.equal(matches(title,quote),false);
  assert.equal(matches(title,fresh),false);
  assert.equal(matches(title,fresh+quote.slice(0,95)),false);
});
