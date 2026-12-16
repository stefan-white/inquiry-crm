// This process is independent of Next.js requests. No account is opted in at startup.
import "./briefing-runtime.mjs";
import { reportError } from "../src/lib/customer-mail/briefing-health";
import dotenv from "dotenv";
import { setTimeout as pause } from "node:timers/promises";
import { join } from "node:path";
import { acquireProcessLock, checkExistingCollector, privateOperations } from "./operation-policy.mjs";
dotenv.config({ path: [".env.local", ".env"], quiet: true });
async function main() {
  const release = acquireProcessLock(join(privateOperations, "collector.sqlite"));
  try {
    checkExistingCollector();
    await runWorker();
  } finally {
    release();
  }
}
async function runWorker() {
  const { syncLockedFolder } = await import("./sync-mail-folders.mjs");
  const { tickCollection, beat } = await import("../src/lib/collection");
  const { prisma } = await import("../src/lib/prisma");
  const { afterCollection, recordWorkerPolicy } =
    await import("../src/lib/customer-mail/worker");
  const { startOperatorForwardTracking, registerOperatorForwards } =
    await import("../src/lib/customer-mail/operator-forward-worker");
  const { archiveCurrentBriefings } =
    await import("../src/lib/customer-mail/briefing-worker");
  await recordWorkerPolicy().catch(() => console.error("无法记录本地派单策略"));
  const { reconcile }=await import("../src/lib/customer-mail/reconcile-briefings");
  let morning:Promise<unknown>|undefined, nextMorning=0, nextAudit=0;
  function checkMorning() {
    if(stop || morning || Date.now()<nextMorning) return;
    morning=scheduledMorning(new Date()).then(result=>{
      nextMorning=Date.now()+(result==="saved" || result==="generated" || result==="deferred" ? 240000 : 25000);
    }).catch(error=>{
      reportError("morning",error);
      nextMorning=Date.now()+5*60000;
    }).finally(()=>{morning=undefined;});
  }
  const { reviewAssignments } = await import("../src/lib/customer-mail/assignment-worker");
  let assignments: Promise<void> | undefined, nextAssignments = 0;
  function checkAssignments() {
    if (stop || assignments || Date.now() < nextAssignments) return;
    nextAssignments = Date.now() + 120000;
    assignments = reviewAssignments(abort.signal).then(result => {
      if (result?.failed) console.error("待指派审查待重试", result.failed);
      if (result?.completed && !result.failed) nextAssignments = Date.now() + 15000;
      if (result?.failed) nextAssignments = Date.now() + 300000;
    }).catch(() => console.error("待指派审查暂不可用"))
      .finally(() => { assignments = undefined; });
  }
  let derived: Promise<void> | undefined;
  let stop = false;
  const abort = new AbortController();
  const shutdown = () => {
    stop = true;
    abort.abort();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  const timer = setInterval(() => {
    checkMorning();
    void beat().catch(() => console.error("收集服务心跳写入失败"));
  }, 30000);
  try {
    checkMorning();
    do {
      try {
        await startOperatorForwardTracking().catch(() => console.error("运营转发监测启动待重试"));
        const online=await tickCollection(syncLockedFolder);
        if (online && !process.argv.includes("--once")) checkAssignments();
        if (!stop && !derived) {
          derived = afterCollection(online)
            .catch(() => console.error("运营档案待重试"))
            .then(async()=>{
              if(stop || Date.now()<nextAudit || !process.env.CRM_MORNING_USER_ID) return;
              const local=new Date(Date.now()+8*3600000).toISOString().slice(11,16);
              if(local>="08:56" && local<"09:05") return;
              nextAudit=Date.now()+10*60000;
              const result=await reconcile();
              if(result?.added) nextAudit=Date.now()+60000;
            })
            .catch(error=>{ nextAudit=Date.now()+120000; reportError("首联任务",error); })
            .then(() => registerOperatorForwards())
            .catch((error) => { reportError("转发登记", error); })
            .then(() => archiveCurrentBriefings())
            .catch((error) => { reportError("hourly", error); })
            .finally(() => {
              derived = undefined;
            });
        }
      } catch {
        console.error("收集服务暂时无法读取或写入任务");
        if (process.argv.includes("--once")) throw Error("单次运行失败");
      }
      if (process.argv.includes("--once") || stop) break;
      await pause(30000, undefined, { signal: abort.signal }).catch(() => {});
    } while (!stop);
  } finally {
    clearInterval(timer);
    await Promise.all([derived, morning, assignments]);
    await prisma.$disconnect();
  }
}
export async function scheduledMorning(now:Date) {
  const { morningWindow,generateMorningReport }=await import("../src/lib/customer-mail/morning-report");
  const {companyNetwork}=await import("../src/lib/company-network");
  if(!companyNetwork(+now).available || !process.env.CRM_MORNING_USER_ID || !morningWindow(now)) return "inactive";
  return generateMorningReport(now,true);
}
if(process.argv[1]?.endsWith("collection-worker.ts")) void main().catch((error) => {
  reportError("worker-start", error);
  process.exitCode = 1;
});
