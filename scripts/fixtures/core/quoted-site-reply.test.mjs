import assert from "node:assert/strict";
import test from "node:test";
import { quotedSiteBody } from "../../../src/lib/customer-mail/site-quoted-reply.ts";

const buyer="contact@buyer.invalid";
const seller="sales@staff.invalid";
const ops="ops@staff.invalid";
const id="00000000-0000-4000-8000-000000000005";
const subject="Fw: New EXAMPLE inquiry from Example";
const text="---- Forwarded Message ----\nFromEXAMPLE<inquiry@send.primary.example.invalid>Date11/20/2026 01:30To<"+ops+
  ">SubjectNew EXAMPLE inquiry from Example\nNew inquiry\nLead ID"+id+"Email"+buyer+"MessageNeed an assembly line";
const root={mailbox:ops,sellerBox:seller,subject,text,recipients:{to:[{address:seller}],cc:[]}};
const envelope={to:[{address:buyer}],cc:[],bccCount:0};
const reply="For sample Q7, could you check the width of the test bench?";
const quoted=reply+"\n---- 转发的邮件 ----\n发件人 info<"+ops+"> 日期 2026年11月25日 13:07 收件人 业务员<"+seller+
  "> 抄送至 主题 "+subject+"\n\n"+text.replace("inquiry\nLead","inquiryLead");
const multi=reply+"\nFrom: Operations <"+ops+">\nDate: 2026-11-25 13:07:12\nTo: Sales <"+seller+">,Other <another@staff.invalid>\nSubject: "+
  subject+"\n\n"+text;

test("website quote accepts existing lead and complete bilingual chain and returns only the new text",()=>{
  assert.equal(quotedSiteBody(root,quoted,buyer,envelope),reply);
  const input={...root,recipients:{to:[{address:"another@staff.invalid"},{address:seller}],cc:[]}};
  assert.equal(quotedSiteBody(input,multi,buyer,envelope),reply);
  assert.equal(quotedSiteBody(root,multi,buyer,envelope),null);
  assert.equal(quotedSiteBody(input,quoted,buyer,envelope),null);
});
test("do not associate partial and repeated quotes, changed leads or uncertain recipients",()=>{
  for(const change of [quoted.slice(0,-3),quoted+text,quoted.replace(id,"1"+id.slice(1)),quoted.replace("assembly","paint"),
    quoted.replace(ops,"other@staff.invalid"),quoted.replace(seller,"other@staff.invalid"),quoted.replace(subject,"Fw: another"),
    quoted.replace(reply,""),quoted.replace(reply,"Automatic reply: "+reply),quoted.replace(reply,"Lead ID"+id+reply)])
    assert.equal(quotedSiteBody(root,change,buyer,envelope),null);
  for(const change of [{bccCount:1},{bccCount:undefined},{bcc:[{address:buyer}]},{cc:[{address:seller}]},
    {to:[{address:seller}]},{to:[{address:buyer},{address:seller}]},{to:[{address:3}]}, {cc:null}])
    assert.equal(quotedSiteBody(root,quoted,buyer,{...envelope,...change}),null);
});
