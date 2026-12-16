import {test} from "node:test";
import assert from "node:assert/strict";
import {noticeGuidance} from "../../../src/lib/customer-mail/notice-guidance.ts";
import {nearbySent} from "../../../src/lib/customer-mail/recall-context.ts";
import {buildMailRuleReviewData,inboxEvidence} from "../../../src/lib/customer-mail/classify.ts";

test("network notices require matching text and origin, leave buyer details for normal intake",()=>{
  const n={fromAddress:"notifications-noreply@linkedin.com",subject:"You have 1 new message",
    textContent:"You have 1 new message View messages:https://example.invalid/order This email was intended for Test. You are receiving LinkedIn notification emails Unsubscribe"};
  const rule=buildMailRuleReviewData(n,1n,2n);
  assert.deepEqual([rule.category,rule.needsReply,rule.hasLeadValue,rule.reviewLevel],["平台消息待核",0,0,"normal"]);
  for(const patch of [{fromAddress:"notifications-noreply@linkedin.com.example.org"},{subject:"Fwd: "+n.subject},
    {textContent:n.textContent+" Please send a quote"},{textContent:n.textContent+" 买家留言"}])
    assert.equal(noticeGuidance({...n,...patch}),null);
  const claim={subject:"您已收到来自 LinkedIn 的发票/订单。",textContent:"库存和价格 接受询价 查看资料",fromAddress:"sender@outside.invalid"};
  assert.equal(noticeGuidance(claim)?.rule,"claimed_platform");
  assert.equal(noticeGuidance({...claim,fromAddress:"a@e.linkedin.com"}),null);
});

test("an internal recall belongs to one recipient, retains the original and can show one later identical forward",()=>{
  const addr=address=>({address}),box="info@staff.example.invalid",one="a@staff.example.invalid",two="b@staff.example.invalid";
  const letter={id:1n,subject:"Fw: RFQ",sender:box,recipients:{to:[addr(one)],cc:[]},text:"specifications",html:"",occurredAt:new Date(1000000)};
  const again={...letter,id:2n,recipients:{to:[addr(two)],cc:[]},occurredAt:new Date(1100000)};
  const receipt={kind:"inbox",subject:"通知：[撤回邮件成功] Fw: RFQ",sender:"postmaster@staff.example.invalid",occurredAt:new Date(1050000),
    text:"您好! 您对邮件进行了撤回操作，结果如下: 发给a@staff.example.invalid 的邮件撤回成功 若通知邮件中未找到所有邮箱的撤回状态，可在发件箱/已发送中找到对应邮件，查看详细的撤回结果"};
  const resolve=(rows,r=receipt)=>nearbySent(r,box,rows);
  assert.deepEqual(resolve([letter,again]),{prior:1n,copied:false,after:2n});
  for(const patch of [{subject:"Re: RFQ"},{sender:two},{occurredAt:new Date(0)},{recipients:again.recipients}])
    assert.equal(resolve([{...letter,...patch},again]),null);
  for(const patch of [{kind:"sent"},{sender:"postmaster@another.example"},{text:receipt.text+" 发给b@staff.example.invalid 的邮件撤回成功"}])
    assert.equal(resolve([letter,again],{...receipt,...patch}),null);
  assert.equal(resolve([letter,{...letter,id:9n},again]),null);
  assert.equal(resolve([letter,{...again,text:"revised"}]).after,null);
  assert.equal(resolve([letter,again,{...again,id:8n}]).after,null);
  assert.deepEqual(resolve([{...letter,recipients:{to:[addr("customer@outside.invalid")],cc:[addr(one)]}},again]),
    {prior:1n,copied:true,after:null});
});

test("review of an unverified platform sender cannot admit an inquiry or create a first-contact event",()=>{
  const box={id:1n,userId:2n,email:"sales@staff.example.invalid",archiveGeneration:0};
  for(const fromAddress of ["candidate@inbox.example.invalid","candidate@post.example.invalid"]){
    const subject="您已收到来自 LinkedIn 的发票/订单。";
    const text="样品 Q7 的库存和价格如何？ 查看资料 接受询价";
    const r=buildMailRuleReviewData({fromAddress,subject,textContent:text},2n,15n);
    assert.equal(r.category,"平台来源待核");
    assert.equal(r.hasLeadValue,0);
    const e=inboxEvidence(box,{kind:"inbox",sender:fromAddress,messageId:"<test@outside.invalid>",subject,text,occurredAt:new Date(12345)},false);
    assert.equal(e,null);
  }
});
