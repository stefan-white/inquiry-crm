// Run in a fresh process under the live collector's loader, never the test TS loader.
import { scheduledMorning } from "../../collection-worker.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { checkCandidate } from "../../candidate-guard.mjs";
import { mock } from "node:test";
import https from "node:https";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";

checkCandidate();
const url = new URL(process.env.DATABASE_URL);
assert.match(url.pathname,/^\/crm_session_mail_[a-f0-9]+$/);
assert.equal(url.hostname,"127.0.0.1");
assert.ok(url.port && url.port !== "3306");
assert.equal(process.env.MAIL_AI_API_KEY,"synthetic");
const app = createRequire(join(process.cwd(),"package.json"));
const { prisma } = app("./src/lib/prisma.ts");
const { localFolder } = app("./src/lib/customer-mail/store.ts");
const { briefingScope } = app("./src/lib/customer-mail/briefing.ts");

const { archiveCurrentBriefings } = app("./src/lib/customer-mail/briefing-worker.ts");
const { getTeamUserContext } = app("./src/lib/team-permissions.ts");
const { reportStatus } = app("./src/lib/customer-mail/briefing-health.ts");
const userId = process.env.CRM_MORNING_USER_ID;
let requests = 0;
mock.method(https, "request", (_url, options, done) => {
  const req = new EventEmitter();
  req.end = () => {
    const fail = ++requests === 1;
    const res = Readable.from([JSON.stringify(fail ? { error:{code:"server_error"} } :
      {model:"gpt-6.3-astra", choices:[{finish_reason:"stop",message:{content:JSON.stringify({points:[
        {title:"核实规格",project:"示例项目",fact:"待确认",action:"请核对原件",refs:[1]}
      ]})}}]})]);
    res.statusCode = fail ? 503 : 200;
    res.headers = {};
    done(res);
  };
  return req;
});
try {
  const chain = await import("../../../src/lib/customer-mail/forward-correspondence.ts");
  assert.equal(typeof chain.readTaskForwardMail,"function");
  const now = new Date(process.argv[2]), day = now.toISOString().slice(0,10);
  const ctx = await getTeamUserContext({userId});
  const boxes = await prisma.mailAccount.findMany({where:{userId:ctx.userId,status:1,deletedAt:null},orderBy:{id:"asc"}});
  const root = join(localFolder(),"daily-briefings");
  const path = join(root,briefingScope(ctx,boxes),day);
  const file = join(path,"ai-morning.json"), backup = join(path,"basic-morning.json");
  const cutoff=new Date(day+"T09:00:00+08:00");
  assert.equal(await scheduledMorning(new Date(+cutoff-1)),"inactive");
  assert.equal(await scheduledMorning(cutoff),"degraded");
  assert.equal(await scheduledMorning(new Date(+cutoff+60000)),"deferred");
  const basic = JSON.parse(await readFile(file));
  assert.equal(reportStatus(basic,day),"degraded");
  assert.deepEqual(basic.degraded,["AI 摘要"]);
  assert.ok(basic.points.some(p => p.references?.some(r => r.href.startsWith("/dashboard/mail/archive"))));
  assert.equal(await scheduledMorning(now),"generated");
  assert.equal(await scheduledMorning(now),"saved");
  const bytes=await readFile(file);
  await writeFile(file,"{");
  await assert.rejects(scheduledMorning(now));
  assert.equal(await readFile(file,"utf8"),"{");
  await writeFile(file,bytes);
  assert.equal(requests,2);
  const full = JSON.parse(await readFile(file));
  assert.equal(reportStatus(full,day),"ready");
  assert.ok(full.points.some(p => p.title.includes("示例项目")));
  assert.deepEqual(JSON.parse(await readFile(backup)),basic);
  await archiveCurrentBriefings(now);
  const hourly = JSON.parse(await readFile(join(root,userId+"-"+ctx.teamRole,day,"09.json")));
  assert.equal(hourly.inquiryChannel,"direct");
  const {supplementDay,reportDate}=app("./src/lib/customer-mail/reconcile-briefings.ts");
  assert.equal(reportDate(new Date(+cutoff-1).toISOString()),day);
  assert.notEqual(reportDate(cutoff.toISOString()),day);
  const item={at:new Date(+cutoff-1).toISOString(),kind:"邮件询盘",title:"test",need:"确认产能",href:"/dashboard/mail/archive?id=12"};
  assert.equal(await supplementDay(path,day,[item],null,now),true);
  assert.equal(await supplementDay(path,day,[item],null,now),false);
  assert.equal(await supplementDay(path,day,[{...item,href:"/dashboard/mail/archive?id=13"}],null,now),true);
  assert.deepEqual(await readFile(file),bytes);
  assert.ok(full.points.some(p=>p.title==="收信覆盖待核对"));
  await unlink(file);
  await unlink(backup);
  console.log("Collector loader: forwarding, hourly, 503 fallback, recovery, idempotency passed");
} finally {
  await prisma.$disconnect();
}
