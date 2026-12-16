import {test} from "node:test";
import assert from "node:assert/strict";
import {platformNotice} from "../../../src/lib/customer-mail/platform-mail.ts";
import {platformEvent,platformReviewHint} from "../../../src/lib/customer-mail/platform-event.ts";
import {reconcilePlatform,decisionsForView} from "../../../src/lib/customer-mail/reviewed-inquiries.ts";

const sender="credit@notice.alibaba.com",id="212345678912345678",number="信用保障订单"+id;
const title="【"+number+"】生意来了！买家向您下了一笔订单，请尽快确认！";
const text="信用保障服务 "+title+" 尊敬的业务员: 买家Jane向您下了一笔"+number+"，请尽快确认 查看订单详情 订单编号: "+id+" 产品名称 数量 单价 总价 订单总价: USD 5";
const original={id:"17",mid:"<fixture@example.invalid>",box:"2",sender,subject:title,text,at:new Date("2025-05-04T09:00:00Z"),to:[],kind:"inbox"};
const event=platformEvent(sender,title,text);
test("credit orders require matching detail numbers, action and sender",()=>{
  assert.equal(event.kind,"order");assert.equal(event.orderId,id);
  const n=platformNotice(original,"inbox");
  assert.equal(n.template.excluded,true);assert.equal(n.event.kind,"order");
  for(const wrong of [text.replace("编号: "+id,"编号: "+id+"0"),text.replace("一笔"+number,"一笔"+number+"8"),
    text.replace("订单总价",""),"买家想下订单",text+" 买家留言 Please quote",text+" [Message]"])
    assert.equal(platformEvent(sender,title,wrong),null);
  assert.equal(platformEvent("other@notice.alibaba.com",title,text),null);
  for(const [tail,detail,kind] of [["您的信用保障订单已关闭","您与买家Jane的"+number+"已关闭","closed"],
    ["生意来了！买家向您下了一个订单，需要您确认物流！","买家Jane发起的一笔"+number+"。该订单需要您确认物流。","logistics"]]){
    const subject="【"+number+"】"+tail;
    const body=text.replace(title,subject).replace("买家Jane向您下了一笔"+number+"，请尽快确认",detail);
    assert.equal(platformEvent(sender,subject,body).kind,kind);
    assert.equal(platformEvent(sender,subject,text.replace(title,subject)),null);
  }
});
test("manager notices require empty reply area; buyer messages and digests retain review",()=>{
  const from="feedback@service.alibaba.com";
  const subject="【Alibaba Notification】Your manager has assigned you an inquiry from Jane";
  const body="Trade Center 重要提示 Notice 请勿直接回复该邮件 立即回复 安装阿里卖家APP ，随时随地回复买家 Email Setting";
  for(const prefix of ["","www.Alibaba.com "])assert.equal(platformEvent(from,subject,prefix+body).kind,"assignment");
  assert.equal(platformEvent(from,subject,body.replace("重要提示","IP:11.**.***.33 重要提示")).kind,"assignment");
  assert.equal(platformEvent(from,subject,body.replace("重要提示","IP:Please quote 重要提示")),null);
  for(const changed of [body.replace("安装","Please quote 3 lines 安装"),body+" 买家留言：报价",body+" [Message]"])
    assert.equal(platformEvent(from,subject,changed),null);
  assert.equal(platformEvent(from,subject.replace("assigned","sent"),body),null);
  assert.equal(platformEvent("seller@service.alibaba.com",subject,body),null);
  const summary="You received new messages from buyers yesterday. Please check your messages.";
  assert.match(platformReviewHint(from,summary,"Buyer sent you messages yesterday."),/会话/);
  assert.match(platformReviewHint("feedback@notice.alibaba.com",summary,"Buyer sent you messages yesterday."),/会话/);
  assert.equal(platformEvent(from,summary,body),null);
  const title="【Alibaba Inquiry Notification】Jane from Italy has sent you an inquiry";
  assert.match(platformReviewHint(from,title,"Hi\n[Message]\nEmail Setting"),/完整留言/);
  assert.equal(platformReviewHint(from,title,"Hi\n[Message] Need 2 lines\nEmail Setting"),undefined);
});
test("verified renderings must agree on action and number; manual evidence takes priority",()=>{
  const d={src:"inbox",accountId:"2",sourceId:"17",verdict:"inquiry",peer:"platform:alibaba",occurredAt:"2025-05-04T09:00:00Z",seal:"A"};
  const a={decision:d,event},b={pairedWith:"inbox/17",decision:{...d,sourceId:"21",seal:"B",verdict:"uncertain"},event};
  for(const group of [[a],[a,b],[b,a]]){
    const review=[];const [x]=reconcilePlatform(group,new Map(),review);
    assert.equal(x.decision.verdict,"not_inquiry");assert.equal(review.length,0);
    assert.equal(decisionsForView(new Map(),[x.decision],"inquiries").length,0);
    assert.equal(d.verdict,"inquiry");
  }
  for(const alt of [null,{...event,orderId:"212345678912345679"},{...event,kind:"closed"}]){
    const review=[]; const [item]=reconcilePlatform([a,{...b,event:alt,decision:{...b.decision,verdict:"inquiry"}}],new Map(),review);
    assert.equal(item.decision.verdict,"uncertain");assert.equal(review.length,1);
  }
  assert.deepEqual(reconcilePlatform([a,b],new Map([["B",{action:"include"}]])),[b]);
  assert.deepEqual(reconcilePlatform([a,b],new Map([["A",{action:"exclude"}]])),[a]);
  const review=[];
  assert.deepEqual(reconcilePlatform([a,b],new Map([["A",{action:"include"}],["B",{action:"exclude"}]]),review),[]);
  assert.equal(review[0].manual,true);
});
