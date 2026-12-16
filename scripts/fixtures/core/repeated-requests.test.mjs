import test from "node:test";
import assert from "node:assert/strict";
import { groupRepeatedRequests, combineRepeatedRequests, copyHref } from "../../../src/lib/customer-mail/repeated-requests.ts";

const at=new Date("2026-12-10T10:28:25Z");
const first={task:1n,inbox:11n,box:3n,generation:0,peer:"buyer@example.invalid",mid:"<one@example.invalid>",
  sent:at,received:at,subject:"Additional RFQ",fingerprint:"same",untouched:1};
const copy={...first,task:2n,inbox:12n,mid:"<two@example.invalid>",sent:new Date(+at+18000),received:new Date(+at+15000)};
test("two verified submissions preserve the earlier physical delivery and any already assigned primary",()=>{
  for (const untouched of [0,1]) {
    const a={...first,untouched};
    assert.deepEqual(groupRepeatedRequests([copy,a]),[{first:a,copy}]);
  }
  for (const changes of [{untouched:0},{inbox:11n},{mid:first.mid},{task:1n},{box:4n},{generation:1},
    {subject:"Another purchase"},{mid:"missing"},{peer:"other@example.invalid"},{fingerprint:"different"},
    {sent:new Date(+at-1)},{received:new Date(+at+60001)}])
    assert.deepEqual(groupRepeatedRequests([first,{...copy,...changes}]),[]);
  assert.deepEqual(groupRepeatedRequests([first,copy,{...copy,task:3n}]),[]);
  for (const subject of ["Re: same","Fw: same","回复：另一笔","  "])
    assert.deepEqual(groupRepeatedRequests([{...first,subject},{...copy,subject}]),[]);
  for (const boundary of ["2026-12-11T00:40:00Z","2026-12-10T16:00:00Z"])
    assert.deepEqual(groupRepeatedRequests([{...first,received:new Date(Date.parse(boundary)-1)},{...copy,received:new Date(boundary)}]),[]);
});
test("a handoff keeps both independently authorized originals and never uses an AI summary as a duplicate key",()=>{
  const pairs=groupRepeatedRequests([first,copy]);
  const make=row=>({href:copyHref(row),originalMessageId:row.mid,originalSender:row.peer,peer:row.peer,
    originalSubject:row.subject,source:"客户直接来信",kind:"邮件询盘",decidedBy:"ai",forwardOriginals:[{quote:"x".repeat(144),originalMessageId:row.mid}]});
  const a=make(first),b=make(copy);
  assert.deepEqual(combineRepeatedRequests([b,a],pairs),[a]);
  assert.deepEqual(a.repeatOriginal,{id:"12",href:b.href});
  assert.deepEqual(a.forwardOriginals.map(o=>o.originalMessageId),[first.mid,copy.mid]);
  assert.equal(combineRepeatedRequests([b],pairs).length,1);
  for(const edit of [{decidedBy:"manual"},{source:"邮件转发"},{kind:"网站表单"},{href:"/other"},{originalSender:"other@example.invalid"}]){
    const changed={...b,...edit};
    assert.equal(combineRepeatedRequests([make(first),changed],pairs).length,2);
  }
});
