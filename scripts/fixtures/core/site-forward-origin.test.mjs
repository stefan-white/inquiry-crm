import assert from "node:assert/strict";
import test from "node:test";
import {verifiedSitePeer} from "../../../src/lib/customer-mail/site-forward-origin.ts";

const id="00000000-0000-4000-8000-000000000006";
const box="operations@fixture.invalid";
const peer="person@example.invalid";
const subject="New EXAMPLE inquiry from Example";
const values=[["Lead ID",id], ["Name","Fixture"],["Email",peer],["Company","Example"],["Message","Need a new line"]];
const rows=values.map(([key,value])=>`<tr><th align="left">${key}</th><td>${value}</td></tr>`).join("");
const source={subject,html:"<h1>New inquiry</h1><table>"+rows+"</table>",text:"NEW INQUIRY\n\n"+values.flat().join("")};
const header=title=>`---- Forwarded Message ----\nFromEXAMPLE<inquiry@send.primary.example.invalid>Date7/14/2026 08:42To<${box}>Subject${title}\n`;
const copy={subject:"Fw: "+subject,text:header(subject)+source.text.replace("NEW INQUIRY","New inquiry"),
  html:'<div><h1>New inquiry</h1><table class="ntes_editor_table"><tbody>'+rows+'</tbody></table></div>'};
test("website forwards require both the original table and the forwarded buyer, ID and request",()=>{
  assert.equal(verifiedSitePeer(copy,source,box),peer);
  for (const [a,b] of [[peer,"second@example.invalid"],[id,id.replace(/^0/,"a")],["Need","Offer"]]) {
    assert.equal(verifiedSitePeer({...copy,html:copy.html.replace(a,b)},source,box),null);
  }
  for (const text of [copy.text.replace("send.primary.example.invalid","send.primary.example.invalid.example.invalid"),
    copy.text.replace(box,"other@fixture.invalid"),copy.text.replace(id,""),copy.text+" more"]) {
    assert.equal(verifiedSitePeer({...copy,text},source,box),null);
  }
  assert.equal(verifiedSitePeer({...copy,html:copy.html+copy.html},source,box),null);
  assert.equal(verifiedSitePeer({...copy,html:copy.html.replace("</tbody>",rows+"</tbody>")},source,box),null);
  assert.equal(verifiedSitePeer({...copy,subject:copy.subject+" new"},source,box),null);
});
test("CN website correspondence uses a unique address before the message and the exact site",()=>{
  const subject="New EXAMPLE CN website inquiry";
  const text=`Lead: ${id}\nSite: https://global.example.invalid\nPage: /contact/\nemail: ${peer}\nmessage: Estimate needed`;
  const match=body=>verifiedSitePeer({subject:"Fw: "+subject,text:header(subject)+body,html:""},{subject,text:body,html:""},box);
  assert.equal(match(text),peer);
  assert.equal(match(text+"\nemail: another@example.invalid"),null);
  assert.equal(match(text.replace("global.example.invalid","global.example.invalid.other.invalid")),null);
  assert.equal(match(text.replace(id,"incorrect")),null);
  assert.equal(match(text.replace(peer,"repone@staff.example.invalid")),null);
  assert.equal(match(text.replace("email: ","message: Quote\nemail: ")),null);
});
