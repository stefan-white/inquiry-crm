import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const node = process.execPath;
const commands = [
  ["--import", "tsx", "--test", ...readdirSync("scripts/fixtures/core")
    .filter(name => name.endsWith(".test.mjs")).sort().map(name => "scripts/fixtures/core/" + name)],
  ["scripts/fixtures/core/verify-session-and-mail.mjs"],
  ["scripts/fixtures/core/verify-whatsapp-followup.mjs"],
  ["scripts/verify-website-leads.mjs"],
  ["scripts/verify-website-customer-conversion.mjs"],
  ["scripts/verify-website-human-origin.mjs"],
  ["scripts/verify-website-intake-owner.mjs"],
];

for (const args of commands) {
  const result = spawnSync(node, args, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MAIL_AI_API_KEY: "",
      OPENAI_API_KEY: "",
      DEEPSEEK_API_KEY: "",
    },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log(JSON.stringify({ coreVerification: "passed", realMailboxConnections: 0, modelCalls: 0 }));
