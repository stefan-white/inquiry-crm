// Independent of the collector. No IMAP access, business writes, or model requests.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { readFile, appendFile, mkdir, writeFile, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import dotenv from "dotenv";
import { companyNetwork } from "../src/lib/company-network.ts";
import { validEdition, hourlyShape, reportStatus, schedule, transitions, localStamp, reportError } from "../src/lib/customer-mail/briefing-health.ts";
import { pathToFileURL } from "node:url";

async function json(file) {
  try { return JSON.parse(await readFile(file,"utf8")); }
  catch (e) { if (e.code === "ENOENT") return null; if (e instanceof SyntaxError) return {}; throw e; }
}
export async function inspect(root, scope, journal, now, journals=[]) {
  const { day, due, hourDay, hour } = schedule(now);
  const reportDay = due ? day : localStamp(now - 86400000).slice(0,10);
  const dir = join(root,"daily-briefings");
  const [note,entry,worker] = await Promise.all([
    json(join(dir,scope,reportDay,"ai-morning.json")),
    json(join(dir,journal,hourDay,hour+".json")),
    json(join(root,"operations-worker.json")),
  ]);
  const status = reportStatus(note,reportDay);
  const issues = [];
  if (status !== "ready") issues.push(({missing:"早报缺失",invalid:"早报损坏",degraded:"早报仅有基础版"})[status]);
  const editorial=await json(join(dir,scope,reportDay,"editorial.json"));
  if(editorial!==null && validEdition(editorial,reportDay)?.inquiryChannel!=="direct") issues.push("人工主报损坏");
  if(Array.isArray(note?.points)){
    if(note.points.some(p=>p?.title==="收信覆盖待核对")) issues.push("早报收信覆盖待核对");
    if(note.points.some(p=>p?.title==="询盘分诊尚未完成")) issues.push("早报分诊尚未完成");
  }
  let missingPast=0;
  for(const name of journals){
    for(let i=0;i<24;i++){
      const key=localStamp(now-600000-3600000*i).slice(0,13);
      const row=await json(join(dir,name,key.slice(0,10),key.slice(11)+".json"));
      if(hourlyShape.safeParse(row).success && row.inquiryChannel==="direct" && localStamp(Date.parse(row.at)).startsWith(key)) continue;
      missingPast++;
      const issue=(name===journal?"运营":"业务员 "+name.split("-")[0]+" ")+"小时留档缺失或损坏";
      if(!issues.includes(issue)) issues.push(issue);
    }
  }
  if(journals.length) for(let i=1;i<=7;i++){
    const day=localStamp(Date.parse(reportDay+"T00:00:00+08:00")-86400000*i).slice(0,10);
    const path=join(dir,scope,day);
    const [auto,manual,extra]=await Promise.all(["ai-morning","editorial","reconciled"].map(f=>json(join(path,f+".json"))));
    if((!auto && !extra) || (auto && reportStatus(auto,day)!=="ready") ||
      (extra && !validEdition(extra,day,true)) || (manual && !validEdition(manual,day))) issues.push(day+" 历史早报异常");
  }
  const hourKey = hourDay + "T" + hour;
  if (!entry?.summary || entry.inquiryChannel !== "direct" || !Number.isFinite(Date.parse(entry.at)) ||
      !localStamp(Date.parse(entry.at)).startsWith(hourKey)) issues.push("运营小时留档异常");
  if (!(Math.abs(now-Date.parse(worker?.checked)) <= 10 * 60000)) issues.push("采集后台状态超时");
  return { reportDay, status, hourKey, missingPast, issues };
}
export async function record(dir, result, now) {
  await mkdir(dir,{recursive:true,mode:0o700});
  const file = join(dir,"latest.json");
  const old = await json(file);
  const change = transitions(old?.issues ?? [],result.issues);
  const checked=new Date(now).toISOString();
  const state = { checked, ...result, notificationDue:change.raised.length || change.cleared.length ? checked : old?.notificationDue };
  const changed = change.raised.length || change.cleared.length;
  if (changed) await appendFile(join(dir,"events.jsonl"),JSON.stringify({...state,...change})+"\n",{mode:0o600});
  const tmp = file+"."+process.pid;
  await writeFile(tmp,JSON.stringify(state),{mode:0o600});
  await rename(tmp,file);
  return changed ? change : null;
}
export async function notifyPending(dir,send){
  const state=await json(join(dir,"latest.json"));
  if(!state?.notificationDue) return;
  const file=join(dir,"mac-accepted.json");
  if((await json(file))?.event===state.notificationDue) return;
  await send(state.issues);
  await writeFile(file+".tmp",JSON.stringify({event:state.notificationDue,accepted:new Date().toISOString()}),{mode:0o600});
  await rename(file+".tmp",file);
}
export function networkIssues(rows,now) {
  const policy=companyNetwork(now);
  const issues=[];
  if(!rows.length || rows.some(p=>!p.enabled || !p.bound)) issues.push("邮箱采集计划或绑定异常");
  if(policy.available && !policy.warming) {
    const bad=rows.filter(p=>!["ok","running"].includes(p.result) || p.failures || p.sentStatus!=="ok" ||
      !p.lastRunAt || !p.lastSyncAt || Math.min(+p.lastRunAt,+p.lastSyncAt)<Math.max(policy.opens,now-15*60000));
    if(bad.length) issues.push("邮箱收发未恢复或补采超时 "+bad.map(p=>String(p.accountId)).join("、"));
  }
  return issues;
}
async function main() {
  process.umask(0o077);
  dotenv.config({path:[".env.local",".env"],quiet:true});
  const app = createRequire(resolve("package.json"));
  const dir = join(homedir(),".inquiry-crm/operations/briefing-watch");
  let result, prisma;
  const now = Date.now();
  try {
    ({ prisma } = app("./src/lib/prisma.ts"));
    const { getTeamUserContext } = app("./src/lib/team-permissions.ts");
    const { briefingScope } = app("./src/lib/customer-mail/briefing.ts");
    const { localFolder } = app("./src/lib/customer-mail/store.ts");
    const { operationsAccess } = app("./src/lib/customer-mail/query.ts");
    const userId = process.env.CRM_MORNING_USER_ID;
    const ctx = userId && await getTeamUserContext({userId});
    if (!ctx || ctx.authRole !== "user" || !(await operationsAccess(ctx))) throw Error("运营用户不可用");
    const boxes = await prisma.mailAccount.findMany({where:{userId:ctx.userId,status:1,deletedAt:null},
      select:{id:true,email:true},orderBy:{id:"asc"}});
    const scope=briefingScope(ctx,boxes);
    const users=await prisma.user.findMany({where:{status:1,role:"user",deletedAt:null},select:{id:true,teamRole:true}});
    const journals=users.map(u=>String(u.id)+"-"+u.teamRole);
    result = await inspect(localFolder(),scope,userId+"-"+ctx.teamRole,now,journals);
    const accounts=await prisma.mailAccount.findMany({where:{status:1,deletedAt:null,userId:{in:users.map(u=>u.id)}},
      select:{id:true,userId:true,lastSyncAt:true,connectionVersion:true}});
    const plans=await prisma.collectionPlan.findMany();
    const rows=accounts.map(b=>{
      const p=plans.find(p=>p.accountId===b.id);
      return {...p,accountId:String(b.id),lastSyncAt:b.lastSyncAt,bound:p?.userId===b.userId && p.connectionVersion===b.connectionVersion};
    });
    const policy=companyNetwork(now);
    result.network=policy.offline?"planned":policy.closing?"draining":policy.warming?"catch-up":"online";
    const external=networkIssues(rows,now);
    result.issues.push(...external);
    if(result.network!=="online"){
      const last=await json(join(dir,"latest.json"));
      for(const issue of last?.issues??[]) if(/^邮箱收发未恢复或补采超时 [0-9、]+$|^网站询盘同步异常$/.test(issue) && !result.issues.includes(issue))
        result.issues.push(issue);
    }
    const review=await json(join(localFolder(),"daily-briefings",scope,"review.json"));
    if(!(Math.abs(now-Date.parse(review?.checked))<20*60000) || review?.errors) result.issues.push("询盘对账未完成");
    if(review?.review?.length) result.issues.push("首联或采购归属待核 "+review.review.length+" 条");
    const pending=await prisma.operatorForwardReceipt.count({where:{userId:ctx.userId,
      status:{notIn:["assigned","assigned_matter","same_owner","same_matter","historical_verified"]}}});
    if(pending) result.issues.push("转发登记待核 "+pending+" 条");
    const {readInquiryQueue}=app("./src/lib/customer-mail/inquiry-queue-view.ts");
    const {rows:queue,counts}=await readInquiryQueue(ctx.userId,1);
    result.queue=Number(counts.pending+counts.retry+counts.stopped);

    if(counts.stopped) result.issues.push("分诊停止重试 "+counts.stopped+" 封");
    if(counts.retry || Number(counts.pending)>queue.length || queue.some(r=>!r.attempts && now-Number(r.at)>3600000)) result.issues.push("分诊积压或待重试 "+result.queue+" 封");
    if(process.env.CRM_INQUIRY_AI==="on"){
      try{
        const {inquiryAuthorization,readInquiryAuthorization}=app("./src/lib/customer-mail/inquiry-authorization.ts");
        const auth=inquiryAuthorization.parse(readInquiryAuthorization());
        const until=Date.parse(auth.expiresAt)-now;
        if(auth.mode!=="routine" || until<=0 || Date.parse(auth.approvedAt)>now) result.issues.push("分诊授权无效");
        else if(until<7*86400000) result.issues.push("分诊授权七天内到期");
      } catch {result.issues.push("分诊授权不可读");}
    } else result.issues.push("常规分诊未启用");
    const pilot=await json(join(homedir(),".inquiry-crm/stage/example-site-pilot/last-poll.json"));
    if(policy.available && !policy.warming && (!pilot?.ok || !(Math.abs(now-Date.parse(pilot.at))<15*60000) ||
      pilot.result?.status==="planned_offline")) result.issues.push("网站询盘同步异常");
  } catch (error) {
    reportError("watch",error);
    result = {status:"unknown",issues:["早报巡检失败"]};
  } finally { await prisma?.$disconnect(); }
  if (process.argv.includes("--check")) { console.log(JSON.stringify(result)); return; }
  await record(dir,result,now);
  await notifyPending(dir,issues=>{
    const text=issues.length ? issues.join("、")+"，请查看 CRM 早报监控。" : "CRM 早报监控异常已恢复。";
    execFileSync("/usr/bin/osascript",["-e","on run argv","-e",'display notification (item 1 of argv) with title "Inquiry CRM 早报"',"-e","end run","--",text],{timeout:8000});
  });
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const timeout = setTimeout(() => process.exit(2),60000);
  main().catch(e => {reportError("watch-run",e); process.exitCode=1;}).finally(()=>clearTimeout(timeout));
}
