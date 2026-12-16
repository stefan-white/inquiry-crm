import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { reportStatus, schedule, transitions, reportError } from "../../../src/lib/customer-mail/briefing-health.ts";

test("Shanghai 09:05 deadline, midnight rollover, grace for hourly writes",()=>{
  const at = s => schedule(Date.parse("2026-12-15T"+s+"+08:00"));
  assert.equal(at("09:04:59").due,false);
  assert.equal(at("09:05:00").due,true);
  assert.equal(at("00:09:59").hourDay,"2026-12-14");
  assert.equal(at("00:10:00").hour,"00");
});
test("missing, unreadable, wrong window and basic editions never pass as complete",()=>{
  const day="2026-12-15", note={source:"test",generatedAt:"2026-12-15T01:01:00.000Z",inquiryChannel:"direct",
    window:"2026-12-14 09:00 至 2026-12-15 09:00（北京）",points:[{title:"检查",action:"核对"}]};
  assert.equal(reportStatus(null,day),"missing");
  assert.equal(reportStatus({...note,points:[]},day),"invalid");
  assert.equal(reportStatus(note,"2026-12-14"),"invalid");
  assert.equal(reportStatus({...note,degraded:["AI"]},day),"degraded");
  assert.equal(reportStatus(note,day),"ready");
  assert.deepEqual(transitions([],["missing"]).raised,["missing"]);
  assert.deepEqual(transitions(["missing"],["missing"]),{raised:[],cleared:[]});
  assert.deepEqual(transitions(["missing"],[]).cleared,["missing"]);
});
test("briefing diagnostics omit mail bodies, paths and secrets",()=>{
  const log=mock.method(console,"error",()=>{});
  try {
    const event=reportError("morning",Object.assign(Error("Cannot find module 'server-only' buyer@example.invalid /private"),{code:"MODULE_NOT_FOUND"}));
    assert.equal(event.reason,"server-only");
    assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments),/buyer|private/);
  } finally { log.mock.restore(); }
});

test("on-disk monitor validates correct scope, grace, failures, recovery and deduplication",async()=>{
  const {inspect,record}=await import("../../briefing-watch.mjs");
  const {mkdtemp,mkdir,writeFile,readFile,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const dir=await mkdtemp(tmpdir()+"/brief-watch-");
  try {
    const now=Date.parse("2026-12-15T01:05:00Z");
    const check=()=>inspect(dir,"ownerScope","2-owner",now);
    const base=dir+"/daily-briefings/";
    const folder=base+"ownerScope/2026-12-15/";
    const journal=base+"2-owner/2026-12-15/";
    await mkdir(folder,{recursive:true}); await mkdir(journal,{recursive:true});
    assert.equal((await check()).issues.length,3);
    await writeFile(journal+"08.json",JSON.stringify({summary:"留档",inquiryChannel:"direct",at:new Date(now-600000).toISOString()}));
    await writeFile(dir+"/operations-worker.json",JSON.stringify({checked:new Date(now).toISOString()}));
    const file=folder+"ai-morning.json";
    assert.deepEqual((await record(dir,await check(),now)).raised,["早报缺失"]);
    assert.equal(await record(dir,await check(),now),null);
    await writeFile(file,"{");
    assert.equal((await check()).status,"invalid");
    const note={source:"test",generatedAt:new Date(now).toISOString(),inquiryChannel:"direct",
      window:"2026-12-14 09:00 至 2026-12-15 09:00（北京）",points:[{title:"检查",action:"核对"}]};
    await writeFile(file,JSON.stringify({...note,degraded:["AI"]}));
    assert.equal((await check()).status,"degraded");
    await writeFile(file,JSON.stringify(note));
    assert.deepEqual((await record(dir,await check(),now)).cleared,["早报缺失"]);
    assert.equal((await readFile(dir+"/events.jsonl","utf8")).trim().split("\n").length,2);
  } finally {await rm(dir,{recursive:true,force:true});}
});

import { companyNetwork,retryTime } from "../../../src/lib/company-network.ts";
import { morningGate } from "../../../src/lib/collection-network.ts";
import { isAutomaticNotice } from "../../../src/lib/customer-mail/briefing-health.ts";
import { networkIssues,notifyPending,record as save } from "../../briefing-watch.mjs";
const at=t=>Date.parse("2026-12-15T"+t+"+08:00");
test("scheduled shutdown, midnight, recovery grace, per-server isolation and retry budget",async(t)=>{
  const previous=process.env.CRM_NETWORK_WINDOW;
  t.after(()=>{ if(previous===undefined) delete process.env.CRM_NETWORK_WINDOW; else process.env.CRM_NETWORK_WINDOW=previous; });
  delete process.env.CRM_NETWORK_WINDOW;
  assert.equal(companyNetwork(at("00:01:00")).available,true);
  assert.equal(companyNetwork(at("23:59:59")).available,true);
  for(const invalid of ["23:00-07:00","07:60-23:00","07:00-24:30","malformed"]){
    process.env.CRM_NETWORK_WINDOW=invalid;
    assert.throws(()=>companyNetwork(at("12:00:00")),/CRM_NETWORK_WINDOW/);
  }
  process.env.CRM_NETWORK_WINDOW="07:00-23:00";
  const open=at("07:00:00");
  assert.equal(companyNetwork(at("22:59:59")).available,true);
  assert.equal(companyNetwork(at("23:00:00")).next,open+86400000);
  assert.equal(retryTime(at("18:00:00"),true),open+86400000);
  assert.equal(retryTime(at("00:00:00"),false),open);
  const rows=[{accountId:1n,enabled:true,bound:true,result:"ok",sentStatus:"ok",lastRunAt:new Date(open-1),lastSyncAt:new Date(open-1)}];
  assert.deepEqual(networkIssues(rows,open-1),[]);
  assert.deepEqual(networkIssues(rows,open+899999),[]);
  assert.equal(networkIssues(rows,open+900000).length,1);
  let calls=0;
  const gate=morningGate(async box=>++calls>2 || box.id===1n);
  const boxes=[1n,2n,3n].map(id=>({id,imapPort:993,imapHost:id===1n?"a":"b"}));
  assert.deepEqual(await gate(boxes,open-1),[]);
  assert.equal(calls,0);
  assert.deepEqual(await gate(boxes,open),[1n]);
  assert.deepEqual(await gate(boxes,open+30000),[1n]);
  assert.equal(calls,2);
  assert.deepEqual(await gate(boxes,open+60000),[1n,2n,3n]);
});
test("failed notification is retried without duplicating accepted events",async()=>{
  const {mkdtemp,rm}=await import("node:fs/promises");
  const dir=await mkdtemp((await import("node:os")).tmpdir()+"/alert-");
  try{
    let n=0;
    await save(dir,{issues:["异常"]},1);
    await assert.rejects(notifyPending(dir,()=>{throw Error("failed");}));
    await save(dir,{issues:["异常"]},2);
    await notifyPending(dir,()=>n++);
    await notifyPending(dir,()=>n++);
    assert.equal(n,1);
    await save(dir,{issues:[]},3);
    await notifyPending(dir,()=>n++);
    assert.equal(n,2);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("exclude automated notices and reject cross-month generated time",()=>{
  assert.ok(isAutomaticNotice("帐户验证码"));
  assert.ok(isAutomaticNotice('Company shared "a file" with you'));
  assert.ok(!isAutomaticNotice("Request for production line"));
  assert.equal(reportStatus({source:"test",generatedAt:"2026-11-15T01:01:00.000Z",inquiryChannel:"direct",
    window:"2026-12-14 09:00 至 2026-12-15 09:00（北京）",points:[{title:"检查",action:"核对"}]},"2026-12-15"),"invalid");
});
