import { digest, intakeVersion } from "./classify";
import { bindingStamp, publicEvidence, reviewChannels, salesChannelPolicy } from "./identity";
import { drain } from "./project";
import { refreshProjectionClock } from "./projection-clock";
import { refreshDirectoryWork } from "./directory-changes";
import {
  atomic,
  bindingSql,
  highWater,
  ingestPage,
  localFolder,
  openReviewDatabase,
  operationsStats,
  operationsStore,
  readDirectory,
  readReviewUsers,
  select,
  setSetting,
  setting,
  storePath,
} from "./store";
import type { MailSource, ReviewBox } from "./types";
import { modelConfig, modelFor } from "@/lib/ai-model";
import { shanghaiDay } from "./inquiry-calendar";
import { readUsage, summarizeUsage } from "./inquiry-usage";
import { PROMPT_VERSION, triageAfterCollection, triageSettings } from "./inquiry-triage";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const sources: MailSource[] = ["inbox", "archive"];

const operationsLockName = () => "crm_ops_" + digest(localFolder()).slice(0, 32);

export async function syncOperations(
  mode: "rebuild" | "increment",
  options: { pages?: number; work?: number; fault?: () => void } = {},
) {
  const database = operationsStore();
  if (!database) throw Error("customer mail store unavailable");
  const sql = await openReviewDatabase();
  const now = Date.now();
  const lock = operationsLockName();
  try {
    await sql.query("SET SESSION TRANSACTION READ ONLY");
    const got = await select<{ got: number }>(sql, "SELECT GET_LOCK(?,0) got", [lock]);
    if (Number(got[0].got) !== 1) return { busy: true };
    await sql.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const boxes = await select<ReviewBox>(sql, bindingSql);
    const users = await readReviewUsers(sql);
    const channels = reviewChannels(boxes, users);
    const stamp = bindingStamp(boxes, channels);

    if (mode === "rebuild") {
      atomic(database, () => {
        for (const source of sources) {
          setSetting(database, "cursor:" + source, "0");
          setSetting(database, "audit:" + source, "0");
          setSetting(database, "checked:" + source, "");
        }
        setSetting(database, "ready", "");
        database.exec("UPDATE work SET status='pending',due=0,error=''");
      });
    } else if (setting(database, "scope") !== stamp) {
      atomic(database, () => {
        for (const source of sources) {
          setSetting(database, "audit:" + source, "0");
          setSetting(database, "checked:" + source, "");
        }
        setSetting(database, "scope", stamp);
        setSetting(database, "ready", "");
        database.exec("UPDATE work SET status='pending',due=0,error=''");
      });
    }
    if (setting(database, "scope") !== stamp) setSetting(database, "scope", stamp);

    const manual = await publicEvidence(localFolder());
    const directory = await readDirectory(sql, boxes, users);
    refreshDirectoryWork(database, directory, manual);
    if (setting(database, "projection") !== intakeVersion)
      atomic(database, () => {
        database.exec("UPDATE work SET status='pending',due=0,error=''");
        setSetting(database, "projection", intakeVersion);
      });

    const limits = options.pages ?? (mode === "rebuild" ? 2500 : 2);
    let changed = 0;
    for (const source of sources) {
      const maximum = await highWater(sql, source);
      let caught = false;
      for (let page = 0; page < limits; page++) {
        const result = await ingestPage(database, sql, source, boxes, channels, maximum, false, options.fault);
        changed += result.changed;
        if (result.done) {
          caught = true;
          break;
        }
      }
      if (caught) {
        const auditMaximum = Math.max(
          maximum,
          Number(database.prepare("SELECT max(id) m FROM sources WHERE src=?").get(source)?.m ?? 0),
        );
        const scans = mode === "rebuild" ? limits : 1;
        for (let page = 0; page < scans; page++) {
          const result = await ingestPage(database, sql, source, boxes, channels, auditMaximum, true);
          changed += result.changed;
          if (result.done) {
            setSetting(database, "checked:" + source, stamp);
            break;
          }
        }
      }
    }
    await sql.rollback();

    atomic(database, () => {
      if (sources.every((source) => setting(database, "checked:" + source) === stamp)) {
        setSetting(database, "ready", stamp);
        if (!setting(database, "intakeBaseline")) {
          setSetting(
            database,
            "intakeBaseline",
            JSON.stringify(
              Object.fromEntries(sources.map((source) => [source, Number(setting(database, "cursor:" + source))])),
            ),
          );
        }
      }
    });
    const baseline: Record<string, number> = JSON.parse(setting(database, "intakeBaseline") || "{}");
    refreshProjectionClock(database, now);
    const project = drain(
      database,
      { boxes, channels, directory, manual, baseline },
      options.work ?? (mode === "increment" ? 24 : 50000),
      now,
    );
    return { busy: false, changed, project, ...operationsStats(database) };
  } finally {
    await sql.end();
    database.close();
  }
}

export async function recordWorkerPolicy(lastIncrement?: string) {
  const ai = triageSettings();
  const transport = !!modelConfig();
  const today = await readUsage(shanghaiDay(new Date())).catch(() => null);
  const folder = localFolder();
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const held = "former@staff.example.invalid";
  const policy = salesChannelPolicy(["repone@staff.example.invalid", "reptwo@staff.example.invalid", held]);
  await writeFile(
    join(folder, "operations-worker.json"),
    JSON.stringify({
      pid: process.pid,
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      checked: new Date().toISOString(),
      historical: policy.historical.has(held),
      eligibleForNewAssignment: policy.active.has(held),
      lastIncrement,
      intakeVersion,
      // Real state: the morning report and, when switched on, inquiry triage call the model.
      models: modelFor,
      modelTransport: transport && (!!process.env.CRM_MORNING_USER_ID || ai.enabled),
      inquiryAi: {
        enabled: ai.enabled && transport,
        promptVersion: PROMPT_VERSION,
        dailyLimit: ai.dailyLimit,
        perRun: ai.perRun,
        today: today && summarizeUsage(today),
      },
      websiteDiscovery: false,
    }),
    { mode: 0o600 },
  );
}

export async function afterCollection(online = true) {
  if (!existsSync(storePath())) return;
  const result = await syncOperations("increment");
  if (result.busy) return;
  // Inquiry triage has its own lock and swallows its own failures; collection never waits on it.
  if (online) await triageAfterCollection();
  await recordWorkerPolicy(new Date().toISOString());
}
