import assert from "node:assert/strict";
import test from "node:test";
import { evidence, inboxEvidence } from "../../../src/lib/customer-mail/classify.ts";

const box={id:1n,userId:7n,email:"info@primary.example.invalid",archiveGeneration:0};
const plan="We plan to buy a small conveyor for the teaching lab.";
const original={kind:"inbox",sender:"buyer@plant.example",subject:"Production fixture enquiry",text:plan,
  messageId:"<purchase@plant.example>",occurredAt:new Date("2024-04-02T10:00:00Z")};
test("a first-person industrial purchase plan becomes an inquiry only on verified fresh intake",()=>{
  const previous=evidence(box,original);
  assert.equal(previous.type,"in");
  const next=inboxEvidence(box,original,false);
  assert.equal(next.type,"inquiry");
  assert.equal(next.fingerprint,previous.fingerprint);
  for(const flag of [true,undefined])assert.deepEqual(inboxEvidence(box,original,flag),previous);
  for(const text of ["I plan to buy new assembly fixtures for our plant.", "We plan to purchase a conveyor for our chassis line."]){
    assert.equal(inboxEvidence(box,{...original,text},false)?.type,"inquiry");
  }
});
test("quoted, conditional, cancelled, external, non-industrial and promotional text cannot promote a weak event",()=>{
  for(const text of [
    "They are planning to purchase welding fixtures.", "If "+plan, "We are not planning to purchase welding fixtures.",
    "We are planning to purchase office snacks.", "We are planning to purchase a training course.",
    "No changes.\n> "+plan, "Noted.\n-----Original Message-----\n"+plan,
    "Thank you.\nFrom: another@plant.example\nSent: Monday\n"+plan,
    plan+"\nThis project is on hold.",plan+"\nWe can supply you with custom fixtures.",
    "Our annual newsletter\n"+plan, "We are planning to purchase a gift.\nWelding shop",
  ]){
    const mail={...original,text};
    assert.deepEqual(inboxEvidence(box,mail,false),evidence(box,mail),text);
  }
  for(const subject of ["Re: Fixture","Fw: Fixture","回复：设备","转发：设备"]){
    const mail={...original,subject};
    assert.deepEqual(inboxEvidence(box,mail,false),evidence(box,mail));
  }
});
