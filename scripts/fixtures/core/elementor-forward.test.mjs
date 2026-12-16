import assert from "node:assert/strict";
import {test} from "node:test";
import {oldFormSubject, verifiedSitePeer} from "../../../src/lib/customer-mail/site-forward-origin.ts";

const mailbox="info@primary.example.invalid";
const text=["Name: Test","Email: buyer@outside.invalid","Phone number: 100","Message: Need a new conveyor",
  "---","Date: 26/02/2026","Time: 08:22","Page URL: https://global.example.invalid/contact/",
  "User Agent: Browser","Remote IP: 192.0.2.1","Powered by: Elementor"].join("\n");
const header="---- 转发的原邮件 ----\n发件人汽车专业生产线设备供应商-示例智能<info@primary.example.invalid>日期2026年2月26日 08:22收件人<info@primary.example.invalid>主题"+oldFormSubject+"\n";
function verify(body=text, override={}, changes={}, relay=mailbox) {
  const original={text:body,html:body.replaceAll("\n","<br />"),subject:oldFormSubject,
    sender:mailbox,recipient:mailbox,submittedAt:new Date("2026-02-26T00:22:49Z"),...override};
  return verifiedSitePeer({text:header+body.replaceAll("\n"," "),subject:"Fw: "+oldFormSubject,html:"",...changes},original,relay);
}

test("self-addressed Elementor inquiry requires the complete matching submission, recipient and original minute",()=>{
  assert.equal(verify(),"buyer@outside.invalid");
  for(const change of [{sender:"relay@outside.invalid"},{recipient:"relay@outside.invalid"},
    {submittedAt:new Date("2026-02-26T00:23:00Z")},{submittedAt:new Date(NaN)},{submittedAt:null},
    {subject:"Other"},{html:text+" extra"},{html:"<div>"+text+"</div>"}]) assert.equal(verify(text,change),null);
  assert.equal(verify(text,{},{},"relay@outside.invalid"),null);
  assert.equal(verify(text,{},{text:header+text.replace("conveyor","booth")}),null);
  assert.equal(verify(text,{},{text:header.replace("08:22","08:21")+text}),null);
  for (const body of [text.replace("Message:","Email: other@outside.invalid\nMessage:"),
    text.replace("conveyor","conveyor\nDate: 25/02/2026"),text.replace("buyer@outside.invalid",mailbox),
    text.replace("global.example.invalid","outside.invalid"),text.replace("Need a new conveyor"," "),
    text.replace("Powered by: Elementor","Powered by: WordPress")]) assert.equal(verify(body),null);
});
