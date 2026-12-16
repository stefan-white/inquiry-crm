import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {replacementOnly} from "../../../src/lib/customer-mail/inbox-copy.ts";
import {verifyRendering} from "../../inbox-render-evidence.mjs";

const hash=v=>createHash("sha256").update(v).digest("hex");
const to=[{address:"agent@office.invalid"}],from=[{address:"purchaser@buyer.invalid"}];
const html="<p>图</p>", body="<p>=E5=9B=BE</p>";
const mid="1234567890123456789";
const source=Buffer.from(["From: purchaser@buyer.invalid","To: agent@office.invalid","Subject: Test","Message-ID: "+mid,
  "Date: Thu, 1 Jan 2026 00:00:00 +0000","MIME-Version: 1.0","Content-Type: multipart/mixed; boundary=fixture",
  "","--fixture","Content-Type: text/html; charset=UTF-8","Content-Transfer-Encoding: quoted-printable","",body,"--fixture--",""].join("\r\n"));
const pair={id:"2",other:"1",archive:"3",validity:"9",uid:55,mid,sender:from[0].address,subject:"Test",leftTo:to,leftCc:[],
  occurredAt:new Date("2026-01-01T00:00:00Z"),bindingDigest:"a".repeat(64),fallbackDigest:hash("图"),intact:html,damaged:"<p>��</p>"};
function fake(change=()=>{}) {
  return {mailbox:{uidValidity:9n,readOnly:true,path:"INBOX"},async fetchOne(uid,q,opt){
    assert.equal(String(pair.uid),uid);assert.equal(opt.uid,true);
    const msg={uid:55,size:source.length,source,bodyParts:new Map([["1",Buffer.from(body)]]),
      bodyStructure:{type:"text/html",part:"1",encoding:"quoted-printable",parameters:{charset:"utf-8"}},
      envelope:{to,from,messageId:mid,subject:"Test",date:pair.occurredAt}};
    change(msg,q,this);return msg;
  }};
}

test("only a single lost Han character is a candidate, never proof by itself",()=>{
  assert.ok(replacementOnly("A��B","A图B"));
  assert.ok(replacementOnly("A���B","A图B"));
  for(const [a,b] of [["A��B","A0B"],["A�B","A图B"],["A��B","A图C"],["��B��","图B图"],["图","图"]])
    assert.equal(replacementOnly(a,b),false);
});

test("the multipart source and original HTML part must independently recover the intact text",async()=>{
  const proof=await verifyRendering(fake(),pair);
  assert.equal(proof.sourceDigest,hash(source));
  assert.equal(proof.fallbackMatches,true);
  for(const mutation of [
    msg=>msg.uid++,msg=>msg.size++,msg=>msg.envelope.messageId="other",msg=>msg.envelope.to=[],
    msg=>msg.bodyParts.clear(),msg=>msg.bodyParts.set("1",Buffer.from("changed")),
    msg=>msg.source=Buffer.from(source.toString().replace("=E5=9B=BE","=E5=9B=BD")),
    (msg,q,c)=>{if(q.bodyParts)c.mailbox.uidValidity++},
    (msg,q,c)=>{c.mailbox.readOnly=false},
  ])await assert.rejects(verifyRendering(fake(mutation),pair));
  await assert.rejects(verifyRendering(fake(),{...pair,fallbackDigest:hash("")}));
});
