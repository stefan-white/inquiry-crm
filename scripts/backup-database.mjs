import { createGzip } from "node:zlib";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { database, client } from "./database-cli.mjs";

async function main() {
  const db = database(), folder = resolve(process.env.BACKUP_DIR || "backups/mysql");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g,"").replace(/\..+$/,"").replace("T","_");
  const file = resolve(folder, db.name + "_" + stamp + "_" + randomUUID() + ".sql.gz");
  const tmp = file + ".partial", manifest = file.replace(/\.sql\.gz$/, ".manifest.json");
  const {proc, done} = client(process.env.MYSQLDUMP_BIN || "mysqldump", [
    "--single-transaction", "--quick", "--routines", "--triggers", "--events", "--hex-blob",
    "--loose-set-gtid-purged=OFF", "--default-character-set=utf8mb4", ...db.args, db.name,
  ], db, ["ignore","pipe","inherit"]);
  try {
    await Promise.all([done, pipeline(proc.stdout, createGzip({level:9}), createWriteStream(tmp,{flags:"wx",mode:0o600}))]);
    await rename(tmp,file);
    await writeFile(manifest, JSON.stringify({ database:db.name, host:db.host, port:db.port,
      createdAt:new Date().toISOString(), backupFile:file },null,2)+"\n",{mode:0o600,flag:"wx"});
    console.log(JSON.stringify({backupFile:file,manifestFile:manifest}));
  } finally { proc.kill(); await rm(tmp,{force:true}); }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
