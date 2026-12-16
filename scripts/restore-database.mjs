import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";
import { Writable, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolve } from "node:path";
import { database, client } from "./database-cli.mjs";
import { maintenanceGate } from "./operation-policy.mjs";

async function main() {
  if (process.env.CONFIRM_RESTORE !== "YES") throw new Error("Refusing restore without CONFIRM_RESTORE=YES");
  if (!process.argv[2]) throw new Error("Missing backup .sql.gz file");
  const db = database(), file=resolve(process.argv[2]);
  const release = await maintenanceGate("restore-database", { inputs: [file] });
  if (!release) return;
  try {
  // Detect missing/truncated archives BEFORE sending any DDL or SQL to the target.
  await pipeline(createReadStream(file), createGunzip(), new Writable({write(_,__,cb){cb();}}));
  const start=(args)=>client(process.env.MYSQL_BIN||"mysql", [...db.args,...args],db,["pipe","ignore","ignore"]);
  const dbIdentifier = "`" + db.name.replaceAll("`", "``") + "`";
  const create=start([]);
  await Promise.all([create.done,pipeline(Readable.from(["CREATE DATABASE IF NOT EXISTS "+dbIdentifier+" DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n"]),create.proc.stdin)]);
  const load=start([db.name]);
  await Promise.all([load.done,pipeline(createReadStream(file),createGunzip(),load.proc.stdin)]);
  console.log(JSON.stringify({restoredFrom:file,database:db.name}));
  } finally { release(); }
}
main().catch(()=>{console.error("Database restore refused or failed; inspect private operation evidence.");process.exitCode=1;});
