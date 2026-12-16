import assert from "node:assert/strict";
import test from "node:test";
import { verifiedSitePeer } from "../../../src/lib/customer-mail/site-forward-origin.ts";

const box="info@staff.example.invalid";
const contact="buyer@example.invalid";
const submittedAt=new Date("2026-10-10T19:02:20Z");
function example(old=false){
  const sender=old?"relay-one@forms.example.invalid":"inquiry@send.primary.example.invalid";
  const subject=old?'example "Buyer Applicant"':"New EXAMPLE website inquiry";
  const text=old?`发件人：Buyer Applicant${contact}\n国家：India\n消息正文：\nNeed service\n-- \n这封邮件来自 (https://equipment.example.invalid/contact/)`:
    `Lead: 00000000-0000-4000-8000-000000000006\nSite: https://www.factory.example.invalid\nPage: /contact\nname: buyer\n\nemail: ${contact}\n\nmessage: Need details`;
  const source={subject,sender,recipient:box,text,html:"",submittedAt};
  const prefix=old?"":`Example_info\n ${box}\n\n`;
  const header=prefix+`---- Forwarded Message ----\nFrom EXAMPLE<${sender}> Date 10/11/2026 03:02 To <${box}> Subject ${subject}  \n`;
  const copy={subject:"Fw: "+subject,text:header+text,html:""};
  return {source,copy,header};
}
for (const old of [false,true]) test((old?"legacy service":"EXAMPLE contact")+" verifies the source, full quote, address and local minute",()=>{
  const {source,copy,header}=example(old);
  assert.equal(verifiedSitePeer(copy,source,box),contact);
  assert.equal(verifiedSitePeer({...copy,text:copy.text.replaceAll("\n","\r\n")},source,box),contact);
  for(const wrong of [{submittedAt:new Date(+submittedAt+60000)},{sender:contact},{recipient:contact},{html:"<p>other</p>"}])
    assert.equal(verifiedSitePeer(copy,{...source,...wrong},box),null);
  for(const text of [copy.text.replace(contact,"other@example.invalid"),copy.text+" changed",
    copy.text.replace("03:02","03:03"),copy.text.replace(source.sender,contact),"not a forwarded message\n"+copy.text])
    assert.equal(verifiedSitePeer({...copy,text},source,box),null);
  for(const text of [source.text+"\nemail: extra@example.invalid",source.text.replace(contact,"repone@staff.example.invalid"),
    source.text.replace(old?"equipment.example.invalid":"factory.example.invalid","malicious.invalid"),
    source.text.replace(old?"Buyer Applicant":"Page: /contact",old?"Someone else":"Page: /unknown")])
    assert.equal(verifiedSitePeer({...copy,text:header+text},{...source,text},box),null);
});
