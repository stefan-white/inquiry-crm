import test from "node:test";
import assert from "node:assert/strict";
import { internalHandoff } from "../../../src/lib/customer-mail/internal-handoff.ts";

const box="info@staff.example.invalid", buyer="team@client.invalid", person="helper@staff.example.invalid";
const to=address=>({to:[{address}],cc:[]});
const title="Supplier assessment";
const first={id:1n,mid:"<first@test>",kind:"inbox",sender:buyer,at:new Date("2026-09-01T01:00:00Z"),recipients:to(box),
  subject:title,text:"Please return the self-assessment questionnaire."};
const original={...first,id:2n,mid:"<second@test>",subject:"Friendly Reminder - "+title,at:new Date("2026-09-04T02:31:50Z"),
  text:"Please complete the self-assessment questionnaire for our proposed line. Our team is still awaiting an update on transfer speed > 20. "+buyer+" <mailto:"+buyer+">"};
const sent={id:3n,mid:"<fw@test>",at:new Date("2026-09-05T00:30:30Z"),kind:"sent",sender:box,recipients:to(person),
  subject:"Fw: "+original.subject,text:`---- Forwarded Message ----
From <${buyer}> Date 09/04/2026 10:31 To <${box}> Subject ${original.subject}
${original.text.split(" <mailto:")[0]}`};
const response={id:4n,mid:"<resp@test>",kind:"inbox",at:new Date("2026-09-05T00:43:30Z"),sender:person,recipients:to(box),
  subject:"Re:  "+original.subject,text:`We will reply within two days.
---- Replied Message ----
From Desk<${box}> Date 09/05/2026 08:30 To Team<${person}> Subject ${sent.subject}
${sent.text}`};
const check=(a=original,b=sent,c=response,others=[first])=>internalHandoff(a,box,buyer,[a,b,c,...others]);
test("only the internal return path is proven by nested NetEase envelopes",()=>{
 const match=check();
 assert.equal(match.prior.id,1n);
 assert.equal(match.to,person);
 assert.equal(match.twoDays,true);
 assert.equal(check(original,sent,{...response,text:response.text.replace("We will reply","We cannot reply")}).twoDays,false);
 assert.equal(check(original,sent,response,[first,{...first,id:8n}]).prior,null);
 assert.equal(check(original,sent,response,[]).prior,null);
});
test("an external copy, ambiguous transfer, stale quote or changed requirement cannot prove an internal exchange",()=>{
 for(const edit of [{sender:buyer},{recipients:to(buyer)},{recipients:{...to(box),cc:[{address:buyer}]}},
   {recipients:{...to(box),bccCount:1}},{at:original.at},{text:response.text.replace("08:30","08:29")},
   {text:response.text.replace("20","22")},{recipients:{...to(box),inReplyTo:"<other@test>"}}])
   assert.equal(check(original,sent,{...response,...edit}),null);
 for(const edit of [{kind:"inbox"},{sender:buyer},{recipients:to(buyer)},{recipients:to(box)},
   {text:sent.text.replace("10:31","10:32")},{text:sent.text.replace(buyer,person)}])
   assert.equal(check(original,{...sent,...edit}),null);
 for(const edit of [{sender:person},{text:original.text.replace("> 20","< 20")},{text:original.text.replace("mailto:"+buyer,"mailto:"+box)}])
   assert.equal(check({...original,...edit}),null);
 for(const copy of [sent,response,original]) assert.equal(check(original,sent,response,[{...copy,id:9n,mid:"<alt@test>"}]),null);
});
