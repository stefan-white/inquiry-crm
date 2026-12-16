// status / increment / rebuild are deterministic local projection and never import a model client.
// triage is the only subcommand that may call the model, and only with an explicit --apply.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import dotenv from "dotenv";
import { maintenanceGate } from "./operation-policy.mjs";

const [command, ...args] = process.argv.slice(2);

function triageArguments(list) {
  const options = { apply: false };
  let mode = "";
  for (let i = 0; i < list.length; i++) {
    const flag = list[i];
    if (flag === "--dry-run" || flag === "--apply") {
      if (mode) throw Error("arguments");
      mode = flag;
      options.apply = flag === "--apply";
    } else if (flag === "--platform" && !options.platform) options.platform = true;
    else if (flag === "--since" && !Number.isNaN(Date.parse(list[i + 1] ?? ""))) options.since = list[++i];
    else if (flag === "--only-mkey" && /^[a-f0-9]{64}$/.test(list[i + 1] ?? "")) options.onlyMkey = list[++i];
    else if (flag === "--limit" && /^[1-9]\d{0,2}$/.test(list[i + 1] ?? "")) options.limit = Number(list[++i]);
    else throw Error("arguments");
  }
  if (!mode || (options.platform && options.apply && (!options.onlyMkey || options.limit !== 1))) throw Error("arguments");
  return options;
}

try {
  if (command === "triage") {
    const options = triageArguments(args);
    dotenv.config({ path: [".env.local", ".env"], quiet: true });
    const { triageNewInquiries } = await import("../src/lib/customer-mail/inquiry-triage.ts");
    const result = await triageNewInquiries(options);
    console.log(JSON.stringify(result.state === "ok" ? {
      state: result.state, mode: result.mode, since: result.since, promptVersion: result.promptVersion,
      settings: result.settings, usage: result.usage, authorizationScope: result.authorizationScope,
      scopeDigest: result.scopeDigest,
      candidates: result.owners.reduce((sum, owner) => sum + owner.candidates, 0),
      candidateDigests: result.owners.flatMap(owner => owner.list.map(item => item.authorizationDigest)),
      decisions: result.owners.reduce((sum, owner) => sum + owner.decisions.length, 0),
    } : { state: result.state }, null, 2));
    process.exit(0);
  }
  if (!["status", "increment", "rebuild"].includes(command) || args.length) throw Error("arguments");
  if (!process.env.DATABASE_URL) {
    const lines = createInterface({ input: createReadStream(".env"), crlfDelay: Infinity });
    for await (const line of lines) {
      if (/^DATABASE_URL=/.test(line)) {
        process.env.DATABASE_URL = dotenv.parse(line).DATABASE_URL;
        break;
      }
    }
  }
  if (command === "status") {
    const { operationsStore, operationsStats } = await import("../src/lib/customer-mail/store.ts");
    const database = operationsStore(true);
    if (!database) throw Error("store unavailable");
    try {
      const { shanghaiDay } = await import("../src/lib/customer-mail/inquiry-calendar.ts");
      const { readUsage, summarizeUsage } = await import("../src/lib/customer-mail/inquiry-usage.ts");
      const inquiryAiUsage = summarizeUsage(await readUsage(shanghaiDay(new Date())));
      console.log(JSON.stringify({ ...operationsStats(database), inquiryAiUsage }, null, 2));
    } finally {
      database.close();
    }
  } else {
    const release = await maintenanceGate("projection-" + command);
    if (!release) process.exit(0);
    try {
    const { syncOperations } = await import("../src/lib/customer-mail/worker.ts");
    console.log(JSON.stringify(await syncOperations(command), null, 2));
    } finally { release(); }
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "unknown";
  console.error("customer mail operation failed", ["arguments", "store unavailable", "customer mail store unavailable", "模型配置无效"].includes(message) ? message : "operation failed");
  process.exitCode = 1;
}
