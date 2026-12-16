import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { backup, DatabaseSync } from "node:sqlite";
import { basename, dirname, join, resolve } from "node:path";
import dotenv from "dotenv";
import { localFolder, operationsStore, setting } from "../src/lib/customer-mail/store.ts";

dotenv.config({ path: [".env.local", ".env"], quiet: true });
process.umask(0o077);

const digest = (data) => createHash("sha256").update(data).digest("hex");
async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function sourcePath(root, directory, path) {
  return path === "company-directory" || path.startsWith("company-directory/")
    ? join(directory, path.slice("company-directory/".length))
    : join(root, path);
}

async function inventory(root, directory) {
  const files = [];
  async function visit(relative, required = false) {
    const dir = sourcePath(root, directory, relative);
    const info = await lstat(dir).catch((error) => {
      if (!required && error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) return;
    if (!info.isDirectory()) throw Error("私有资料目录类型异常");
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(relative, entry.name);
      if (relative === "operations" && entry.name !== "proposals" &&
          !/^(reviewed-|history-crosscheck-).+\.json$/.test(entry.name)) continue;
      if (relative === "company-directory") {
        if (/^attachments-\d+$/.test(entry.name)) {
          await visit(path, true);
          continue;
        }
        if (!/^(review|followup)-\d+\.json$/.test(entry.name)) continue;
        if (!entry.isFile()) throw Error("公司核验资料类型异常");
      } else if (relative.startsWith("company-directory/")) {
        if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
        if (!entry.isFile()) throw Error("公司核验附件类型异常");
        files.push(path);
        continue;
      }
      if (entry.isDirectory()) await visit(path, true);
      else if (entry.name.endsWith(".json")) {
        if (!entry.isFile()) throw Error("备份范围存在非常规文件");
        files.push(path);
      }
    }
  }
  await visit("operations", true);
  for (const dir of ["daily-briefings", "followup-reviews", "inquiry-ai"]) await visit(dir);
  await visit("company-directory");
  const organization = "reviewed-organization-sources.json";
  const orgFile = await lstat(join(root, organization)).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (orgFile) {
    if (!orgFile.isFile()) throw Error("公司资料来源文件类型异常");
    files.push(organization);
  }
  if (!files.length) throw Error("没有可备份的私有资料");
  return files.sort();
}

function intakeBaseline() {
  const db = operationsStore(true);
  try {
    const value = db && setting(db, "intakeBaseline");
    return value ? JSON.parse(value) : null;
  } finally { db?.close(); }
}

async function readOriginal(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return await handle.readFile(); } finally { await handle.close(); }
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.length && !(flags.length === 1 && flags[0] === "--with-projection")) throw Error("仅支持 --with-projection");
  const root = localFolder(), folder = resolve("backups/private");
  const directory = resolve(".local/company-directory");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(folder, ".backup-"));
  const staging = join(work, "snapshot"), restored = join(work, "restored");
  const archive = join(work, "archive.tar.gz");
  try {
    await mkdir(staging, { mode: 0o700 });
    const paths = await inventory(root, directory), files = [];
    const baseline = intakeBaseline();
    for (const path of paths) {
      const data = await readOriginal(sourcePath(root, directory, path));
      await mkdir(dirname(join(staging, path)), { recursive: true, mode: 0o700 });
      await writeFile(join(staging, path), data, { mode: 0o600, flag: "wx" });
      files.push({ path, bytes: data.length, sha256: digest(data) });
    }
    if (JSON.stringify(await inventory(root, directory)) !== JSON.stringify(paths) ||
        JSON.stringify(intakeBaseline()) !== JSON.stringify(baseline)) throw Error("备份期间文件清单或历史分界已变动，请重试");
    for (const file of files) {
      if (digest(await readOriginal(sourcePath(root, directory, file.path))) !== file.sha256) throw Error("备份期间源文件已更新，请重试");
    }
    if (flags.includes("--with-projection")) {
      const source = operationsStore(true);
      if (!source) throw Error("档案索引不存在");
      const path = "operations/dossiers.sqlite", copy = join(staging, path);
      try { await backup(source, copy); } finally { source.close(); }
      await chmod(copy, 0o600);
      const db = new DatabaseSync(copy);
      try {
        db.exec("PRAGMA journal_mode=DELETE");
        if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
            (setting(db, "intakeBaseline") || "null") !== JSON.stringify(baseline)) throw Error("档案快照校验失败");
      } finally { db.close(); }
      files.push({ path, bytes: (await lstat(copy)).size, sha256: await fileDigest(copy) });
    }
    const createdAt = new Date().toISOString();
    const manifest = JSON.stringify({ version: 2, scope: basename(root), createdAt, intakeBaseline: baseline, files }, null, 2) + "\n";
    await writeFile(join(staging, "manifest.json"), manifest, { mode: 0o600 });
    const tarOptions = { env: { ...process.env, COPYFILE_DISABLE: "1" } };
    execFileSync("tar", ["-czf", archive, "-C", staging, "."], tarOptions);
    await mkdir(restored, { mode: 0o700 });
    execFileSync("tar", ["-xzf", archive, "-C", restored], tarOptions);
    if (await readFile(join(restored, "manifest.json"), "utf8") !== manifest ||
        JSON.stringify(await inventory(restored, join(restored, "company-directory"))) !== JSON.stringify(paths)) throw Error("恢复清单不一致");
    for (const file of files) {
      const path = join(restored, file.path);
      if (await fileDigest(path) !== file.sha256 || ((await lstat(path)).mode & 0o077)) {
        throw Error("恢复文件的校验值或权限有误");
      }
    }
    const name = "crm-private-" + createdAt.replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8) + ".tar.gz";
    const target = join(folder, name);
    await rename(archive, target);
    console.log(JSON.stringify({ archive: target, restoredAndVerified: files.length, scope: basename(root) }));
  } finally { await rm(work, { recursive: true, force: true }); }
}

main().catch((error) => { console.error("私有备份失败", error.message); process.exitCode = 1; });
