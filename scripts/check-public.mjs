// Run after staging changes. Never print a matched value, path or mail address.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const git = (...args) => execFileSync("git", args, { maxBuffer: 16 * 1024 * 1024 });
const files = git("ls-files", "-s", "-z").toString().split("\0").filter(Boolean);
const services = /^(?:(?:[\w-]+\.)*(?:alibaba\.com|made-in-china\.com|linkedin\.com)|qiye\.163\.com|trip\.com)$/i;
const reserved = /(?:^|\.)(?:invalid|test|example|example\.(?:com|net|org))$/i;
let errors = 0;
for (const [index, entry] of files.entries()) {
  const [info, ...parts] = entry.split("\t");
  const path = parts.join("\t");
  const [mode, oid, stage] = info.split(" ");
  function reject(reason) {
    errors++;
    console.error("Tracked entry %d failed review (%s)", index + 1, reason);
  }
  if (mode !== "100644" || stage !== "0" ||
      /(?:^|\/)(?:\.env(?:\..*)?|\.local|backups?|wecom-members\.json|\.npmrc|\.netrc)(?:\/|$)|\.(?:eml|mbox|pem|key|p12|pfx|log|sqlite\w*|db|sql|zip|gz|har|csv|xlsx?|pdf|bak|dump)$/i.test(path)
      && path !== ".npmrc" && path !== ".env.example" && !/^prisma\/migrations\/\w+\/migration\.sql$/.test(path)) {
    reject("file type");
    continue;
  }
  const bytes = git("cat-file", "blob", oid);
  if (path === ".npmrc" && bytes.toString().trim() !== "engine-strict=true") reject("registry configuration");
  if (path === "docs/images/followups.png" &&
      createHash("sha256").update(bytes).digest("hex") === "995b2dc12e0ac09ba9ec53536f691890256572142b21e7e119998a48df248a74") continue;
  if (bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes)) {
    reject("unreviewed binary");
    continue;
  }
  const text = path + "\n" + bytes.toString();
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[\w-]{24,}|\bAKIA[A-Z0-9]{16}\b|\/Users\/[^/\s]+\//.test(text)) reject("credential or home path");
  if (path === ".env.example" && /^(?:\w*(?:PASSWORD|SECRET|TOKEN|API_KEY|ENCRYPTION_KEY)|DATABASE_URL)=.+/m.test(text)) reject("populated configuration");
  if (path.endsWith(".sql") && /\busername\b[`"]?\s*=\s*['"]/i.test(text)) reject("literal user mapping");
  for (const [, host] of text.matchAll(/[\w.+%-]+@([\w.-]+\.[a-z]{2,})\b/gi)) {
    if (!reserved.test(host) && !services.test(host)) {
      reject("mail domain");
      break;
    }
  }
}
if (!files.length || errors) process.exitCode = 1;
else console.log("Public file checks passed for %d tracked entries", files.length);
