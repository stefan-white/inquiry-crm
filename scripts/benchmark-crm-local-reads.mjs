// Compare the five read-only operational views at one cutoff. Run with --help for arguments.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { fileURLToPath } from "node:url";

const help = "node --env-file=<private-env-file> scripts/benchmark-crm-local-reads.mjs <baseline-project> <candidate-project> <operations-dir> <ISO-cutoff-with-timezone>";
const ledgers = ["reviewed-inquiries.json", "reviewed-profiles.json", "reviewed-sales.json"];
const script = fileURLToPath(import.meta.url);
class BenchmarkError extends Error {}
function check(condition, message) { if (!condition) throw new BenchmarkError(message); }
const digest = value => createHash("sha256").update(JSON.stringify(value,
  (_, part) => typeof part === "bigint" ? String(part) : part)).digest("hex");

async function readViews(snapshot, cutoff) {
  const source = process.cwd(), req = createRequire(join(source, "package.json"));
  req("tsx/cjs");
  const app = path => req("./src/lib/" + path + ".ts");
  const { storePath, operationsStore } = app("customer-mail/store");
  const { readDailyInquiries } = app("customer-mail/daily");
  const { readFollowupWork } = app("customer-mail/followup-work");
  const { readUnifiedCustomers, operationsAccess } = app("customer-mail/query");
  const { getTeamUserContext } = app("team-permissions");
  const { prisma } = app("prisma");
  // The parent created this private snapshot. Each version creates derived indexes on its own copy.
  const privateDir = mkdtempSync(join(snapshot, "view-"));
  process.chdir(privateDir);
  try {
    const target = storePath();
    check(resolve(target).startsWith(privateDir + "/"), "Unexpected local store path");
    mkdirSync(dirname(target), {recursive:true, mode:0o700});
    copyFileSync(join(snapshot, "dossiers.sqlite"), target, constants.COPYFILE_FICLONE);
    for (const file of ledgers) if (existsSync(join(snapshot,file))) copyFileSync(join(snapshot,file),join(dirname(target),file));
    const db = operationsStore();
    let volume;
    try {
      volume = { evidence: db.prepare("SELECT COUNT(*) AS n FROM evidence").get().n,
        buckets: db.prepare("SELECT COUNT(*) AS n FROM work").get().n };
    } finally { db.close(); }
    const ctx = await getTeamUserContext({userId:process.env.CRM_MORNING_USER_ID});
    check(ctx?.isCompanyManager, "Configured operator context is unavailable");
    const views = [
      ["daily-direct", () => readDailyInquiries(ctx, undefined, undefined, {now:cutoff})],
      ["daily-platform", () => readDailyInquiries(ctx, undefined, undefined, {now:cutoff,channel:"platform"})],
      ["board-direct", () => readFollowupWork(ctx, {queue:"all"}, cutoff)],
      ["board-platform", () => readFollowupWork(ctx, {queue:"all",channel:"platform"}, cutoff)],
      ["customer-catalog", async () => readUnifiedCustomers(ctx, await operationsAccess(ctx), {view:"board"})],
    ];
    const results = [];
    for (const [name, read] of views) {
      const times = [], full = [], business = [];
      for (let run = 0; run < 4; run++) {
        const start = performance.now(), value = await read(), elapsed = performance.now() - start;
        if (name.startsWith("daily-")) check(value.mailState === "ready", "Snapshot and operator binding do not match");
        if (run === 0) continue;
        times.push(elapsed);
        full.push(digest(value));
        business.push(name.startsWith("daily-") ? digest({...value,lastSyncAt:null}) : full.at(-1));
      }
      times.sort((a,b) => a-b);
      results.push({name,p50:times[1],p90:times[2],full,business});
    }
    return {volume,results};
  } finally {
    process.chdir(source);
    await prisma.$disconnect();
  }
}

async function compare([baseline, candidate, state, when]) {
  check(when && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(when) && Number.isFinite(Date.parse(when)), "Supply an ISO cutoff with an explicit timezone");
  let url;
  try { url = new URL(process.env.DATABASE_URL); } catch { throw new BenchmarkError("Set the loopback DATABASE_URL using --env-file"); }
  check(url.protocol === "mysql:" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname), "A local MySQL URL is required");
  check(/^\d+$/.test(process.env.CRM_MORNING_USER_ID || ""), "Set CRM_MORNING_USER_ID using --env-file");
  const projects = [baseline,candidate].map(p => realpathSync(p));
  check(projects.every(p => existsSync(join(p,"src/lib/customer-mail/daily.ts"))), "Source project not found");
  const stateDir = realpathSync(state), sqlite = join(stateDir,"dossiers.sqlite");
  check(lstatSync(sqlite).isFile(), "Operations directory must contain a regular dossiers.sqlite");
  const temp = realpathSync(mkdtempSync(join(tmpdir(),"crm-private-reads-")));
  const cleanup = () => rmSync(temp,{recursive:true,force:true});
  process.once("exit", cleanup);
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  try {
    const db = new DatabaseSync(sqlite,{readOnly:true});
    try { await backup(db,join(temp,"dossiers.sqlite")); } finally { db.close(); }
    chmodSync(join(temp,"dossiers.sqlite"),0o600);
    for (const name of ledgers) {
      const file = join(stateDir,name);
      if (!existsSync(file)) continue;
      check(lstatSync(file).isFile(), "Ledger must be a regular file");
      copyFileSync(file,join(temp,name)); chmodSync(join(temp,name),0o600);
    }
    const [left,right] = projects.map(cwd => {
      const child = spawnSync(process.execPath,[script,"--snapshot-worker",temp,when],{cwd,encoding:"utf8"});
      check(child.status === 0, "Local read failed. Verify both built sources, operator, snapshot and local database connection.");
      return JSON.parse(child.stdout);
    });
    check(JSON.stringify(left.volume)===JSON.stringify(right.volume), "Snapshot volumes differ");
    console.log(JSON.stringify({...left.volume,samplesPerVersion:3}));
    let sameBusiness = true;
    left.results.forEach((a,i) => {
      const b=right.results[i];
      check(b.name===a.name,"Missing measurement");
      const equal = new Set([...a.business,...b.business]).size===1;
      sameBusiness &&= equal;
      console.log(JSON.stringify({name:a.name,
        baseline:{p50Ms:+a.p50.toFixed(2),p90Ms:+a.p90.toFixed(2)},candidate:{p50Ms:+b.p50.toFixed(2),p90Ms:+b.p90.toFixed(2)},
        fullEqual:new Set([...a.full,...b.full]).size===1,businessEqual:equal}));
    });
    if (!sameBusiness) process.exitCode=1;
  } finally { cleanup(); process.removeListener("exit",cleanup); }
}

try {
  const args = process.argv.slice(2);
  if (args.length===1 && ["--help","-h"].includes(args[0])) console.log(help);
  else if (args[0]==="--snapshot-worker" && args.length===3) {
    const dir=realpathSync(args[1]);
    check(dirname(dir)===realpathSync(tmpdir()) && /^crm-private-reads-[a-z0-9]+$/i.test(basename(dir)),
      "Invalid worker snapshot directory");
    process.stdout.write(JSON.stringify(await readViews(dir,new Date(args[2]))));
  } else {
    check(args.length===4,help);
    await compare(args);
  }
} catch (error) {
  console.error(error instanceof BenchmarkError ? error.message : "Local benchmark failed to read its inputs");
  process.exitCode=1;
}
