import assert from "node:assert/strict";
import { test } from "node:test";
import { teamReplies } from "../../../src/lib/customer-mail/team-replies.ts";

const agent="prior@internal.test", op="office@internal.test", rep="sales@internal.test", peer="buyer@external.test";
const channels={ publicBoxes:new Set([op]),owners:new Map([[rep,"3"]]),lanes:new Set([rep,agent]),
  internal:x=>x.endsWith("@internal.test") };
const quote=x=>"From Name <"+x.sender+"> Date 4/4/2026 To Name <"+x.recipient+"> Subject "+x.subject+" "+x.body;
function sample(){
  const mail=(id,sender,recipient,kind,subject,body,parent="")=>{
    const mailbox=kind==="inbox"?recipient:sender;
    return {id,mid:"<"+id+">",box:mailbox,mailbox,sender,recipient,kind,subject,body,parent,at:new Date(id*1000),cc:0};
  };
  const request=mail(1,peer,agent,"inbox","RE: line","Please supply the specification and the drawings. ".repeat(5));
  const handoff=mail(2,agent,op,"sent","Fw: RE: line",quote(request));
  const relay=mail(3,op,rep,"sent","Fw: line",quote(handoff));
  const sent=mail(4,agent,peer,"sent","Re: line","See the attached file. "+quote(request),request.mid);
  const follow=mail(5,peer,agent,"inbox","RE: line","Additional questions",sent.mid);
  const copy=(x,id)=>({...x,id,kind:"inbox",mailbox:x.recipient,box:x.recipient});
  return [request,handoff,relay,sent,follow,copy(handoff,6),copy(relay,7)];
}
test("nested forwards keep transfer target and actual sender separate",()=>{
  const [row]=teamReplies(sample().reverse(),channels);
  assert.equal(row.op.recipient,rep);
  assert.equal(row.answer.sender,agent);
  assert.equal(row.confirmed,true);
  assert.deepEqual(row.chain.map(x=>x.id),[4,5]);
});
test("a complete quote without reply header stays pending and cannot extend the chain",()=>{
  const rows=sample();rows[3].parent="";
  const [row]=teamReplies(rows,channels);
  assert.equal(row.confirmed,false);
  assert.equal(row.chain.length,1);
});
test("reject mismatched copies, nonrecipients, changed request, wrong chronology and unrelated replies",()=>{
  for(const [i,patch] of [[3,{parent:"<other>"}],[3,{recipient:op}],[3,{sender:rep}],[3,{subject:"Re: LC"}],
    [3,{at:new Date(2200)}],[0,{body:"a".repeat(190)}],[2,{cc:1}],[5,{mid:"<other>"}],
    [6,{body:"partial"}],[6,{mailbox:op}],[0,{sender:rep}],[0,{box:"stale"}]]){
    const rows=sample(); Object.assign(rows[i],patch);
    assert.equal(teamReplies(rows,channels).length,0,JSON.stringify(patch));
  }
});
test("ambiguous sources, missing delivery and unrelated same-subject followups fail closed",()=>{
  const rows=sample();
  assert.equal(teamReplies([...rows,{...rows[0],mid:"<extra>",id:9}],channels).length,0);
  assert.equal(teamReplies(rows.slice(0,6),channels).length,0);
  assert.equal(teamReplies(rows,{...channels,owners:new Map()}).length,0);
  rows[4].sender="another@external.test";
  assert.deepEqual(teamReplies(rows,channels)[0].chain.map(x=>x.id),[4]);
});
test("earlier correspondence follows visible participants and never changes the assignment",()=>{
  const rows=sample(), also="engineer@external.test";
  const first={...rows[0],id:9,mid:"<root@external.test>",at:new Date(100),copied:[also],body:"Initial inquiry"};
  const multi={...rows[0],id:10,sender:also,recipient:"",to:[agent,peer],mid:"<multi@external.test>",
    parent:first.mid,at:new Date(400)};
  rows[0].copied=[also];rows[0].parent=multi.mid;
  const review=()=>teamReplies([...rows,first,multi],channels)[0];
  assert.deepEqual(review().history.map(x=>x.id),[9,10]);
  assert.equal(review().op.recipient,rep);
  assert.equal(review().chain.length,2);
  first.copied=[];
  assert.deepEqual(review().history.map(x=>x.id),[10]);
  rows[0].copied=[];
  assert.deepEqual(review().history,[]);
  rows[0].copied=[also];multi.to=[agent,rep];
  assert.deepEqual(review().history,[]);
  multi.to=[agent,peer];multi.at=new Date(2000);
  assert.deepEqual(review().history,[]);
});
