import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";

export const privateOperations = path.join(userInfo().homedir, ".inquiry-crm/operations");
const ignored = new Set([".git", "node_modules", ".next", ".local", "backups", "generated", "coverage"]);
export const hash = value => createHash("sha256").update(value).digest("hex");
export function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
export const fingerprint = value => hash(canonical(value));

export function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077 ||
      (process.getuid && stat.uid !== process.getuid()) ||
      fs.realpathSync(directory) !== path.resolve(directory))
    throw Error("Private operation directory is not isolated.");
}

export function readPrivateJson(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077 ||
      (process.getuid && stat.uid !== process.getuid()))
    throw Error("Operation receipt must be a private regular file.");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function acquireProcessLock(file) {
  privateDirectory(path.dirname(file));
  try {
    fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600));
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077 || (process.getuid && stat.uid !== process.getuid()))
    throw Error("Operation lock must be private.");
  const database = new DatabaseSync(file);
  try {
    database.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
  } catch {
    database.close();
    throw Error("Another process holds the operation lock.");
  }
  let released = false;
  return () => {
    if (!released) {
      released = true;
      database.close();
    }
  };
}

export function assertNoOtherCollector(processes, pid = process.pid) {
  const entries = processes.trim().split("\n").map(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return match && { pid: Number(match[1]), parent: Number(match[2]), command: match[3] };
  }).filter(Boolean);
  const ancestors = new Set();
  for (let current = pid; current && !ancestors.has(current); current = entries.find(entry => entry.pid === current)?.parent)
    ancestors.add(current);
  if (entries.some(entry => !ancestors.has(entry.pid) &&
      /(?:^|\/)(?:node|tsx)(?:\s|$)/.test(entry.command.split(" --")[0]) &&
      /(?:^|[\s/])collection-worker\.(?:ts|js)(?:\s|$)/.test(entry.command)))
    throw Error("An existing collector must be drained and stopped before starting another.");
}

export function checkExistingCollector() {
  const result = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  if (result.error || result.status !== 0) throw Error("Cannot establish current collector identity.");
  assertNoOtherCollector(result.stdout);
}

export function treeManifest(root, names = ["src", "scripts", "prisma", "public", ".github", "package.json",
  "package-lock.json", "next.config.ts", "tsconfig.json", "eslint.config.mjs", "prisma.config.ts", ".node-version", ".npmrc"]) {
  const files = {};
  function visit(relative) {
    const target = path.join(root, relative);
    if (!fs.existsSync(target)) return;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) throw Error("Source and artifact manifests reject symbolic links.");
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target).sort())
        if (!ignored.has(name)) visit(path.join(relative, name));
    } else if (stat.isFile()) files[relative.split(path.sep).join("/")] = hash(fs.readFileSync(target));
  }
  for (const name of names) visit(name);
  return { digest: fingerprint(files), files };
}

export function configFingerprint(environment = process.env) {
  return fingerprint(Object.fromEntries(Object.entries(environment).filter(([key]) =>
    /^(?:DATABASE_URL|SHADOW_DATABASE_URL|MYSQL_BIN|MYSQLDUMP_BIN|JWT_|MAIL_|CRM_|WEBSITE_|ADMIN_)/.test(key) &&
    !/^CRM_(?:OPERATION_|CORE_TEST_)/.test(key))));
}

export async function databaseIdentity(value) {
  const url = new URL(value);
  if (url.protocol !== "mysql:" || !url.pathname.slice(1) || url.search || url.hash)
    throw Error("Invalid database target.");
  const connection = await mysql.createConnection({ uri: value, connectTimeout: 5000 });
  try {
    const [[identity]] = await connection.query("SELECT @@server_uuid serverId, DATABASE() databaseName, CURRENT_USER() account");
    return fingerprint({ host: url.hostname, port: url.port || "3306", ...identity });
  } finally {
    await connection.end();
  }
}

export function validateApproval(approval, scope, now = Date.now()) {
  if (!approval || approval.version !== 1 || approval.scopeDigest !== fingerprint(scope) ||
      !/^[a-f0-9]{32}$/.test(approval.id ?? "") ||
      typeof approval.authorizationReference !== "string" || !approval.authorizationReference.trim() ||
      !Number.isFinite(Date.parse(approval.approvedAt)) || Date.parse(approval.approvedAt) > now ||
      !Number.isFinite(Date.parse(approval.expiresAt)) || Date.parse(approval.expiresAt) <= now ||
      Date.parse(approval.expiresAt) - Date.parse(approval.approvedAt) > 3600000)
    throw Error("Missing, expired or mismatched operation approval.");
  return approval.id;
}

export function consumeApproval(approval, scope, directory = privateOperations, now = Date.now()) {
  const id = validateApproval(approval, scope, now);
  privateDirectory(directory);
  fs.writeFileSync(path.join(directory, id + ".consumed.json"),
    JSON.stringify({ version: 1, id, scopeDigest: fingerprint(scope), consumedAt: new Date(now).toISOString() }),
    { flag: "wx", mode: 0o600 });
}

export async function maintenanceGate(operation, { inputs = [], details = {} } = {}) {
  const allowed = ["restore-database", "seed-admin", "reviewed-profiles", "reviewed-sales", "import-whatsapp",
    "website-backfill", "historical-sync", "projection-rebuild", "projection-increment", "verify-recovery"];
  if (!allowed.includes(operation)) throw Error("Unsupported maintenance capability.");
  if (process.env.CRM_OPERATION_MODE !== "plan" && !process.env.CRM_OPERATION_APPROVAL)
    throw Error("A reviewed operation receipt is required before maintenance writes.");
  const root = fs.realpathSync(process.cwd());
  const scope = {
    version: 1, operation, root, details,
    sourceDigest: treeManifest(root).digest,
    configDigest: configFingerprint(),
    databaseDigest: await databaseIdentity(process.env.DATABASE_URL),
    inputs: inputs.map(file => ({ path: fs.realpathSync(file), sha256: hash(fs.readFileSync(file)) })),
  };
  if (process.env.CRM_OPERATION_MODE === "plan") {
    console.log(JSON.stringify({ scope, scopeDigest: fingerprint(scope), writes: 0 }));
    return null;
  }
  const file = path.resolve(process.env.CRM_OPERATION_APPROVAL);
  if (file.startsWith(root + path.sep)) throw Error("Approval must be stored outside the source workspace.");
  const release = acquireProcessLock(path.join(privateOperations, "maintenance.sqlite"));
  try {
    consumeApproval(readPrivateJson(file), scope);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
