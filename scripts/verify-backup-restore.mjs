// Restore one existing local backup into a disposable database with a scoped user.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { spawn } from 'node:child_process';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import { maintenanceGate } from './operation-policy.mjs';
import { protectedDataFingerprint } from './protected-data.mjs';

process.umask(0o077);
const env = {};
for (const file of ['.env', '.env.local']) if (fs.existsSync(file)) Object.assign(env, dotenv.parse(fs.readFileSync(file)));
const source = new URL(env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(source.hostname)) throw new Error('Local database required');
const backup = path.resolve(process.argv[2] || '');
if (!backup.startsWith(path.resolve('backups') + path.sep) || !backup.endsWith('.sql.gz') || !fs.statSync(backup).isFile()) throw new Error('Existing project backup required');
Object.assign(process.env, env);
const release = await maintenanceGate("verify-recovery", { inputs: [backup] });
if (!release) process.exit(0);
const suffix = randomBytes(8).toString('hex');
const database = `crm_restore_verify_${suffix}`, user = `restore_${suffix}`, password = randomBytes(32).toString('hex');
const connection = { host: source.hostname, port: Number(source.port) || 3306,
  user: decodeURIComponent(source.username), password: decodeURIComponent(source.password), database: source.pathname.slice(1),
  supportBigNumbers: true, bigNumberStrings: true, timezone: "Z" };
const folder = path.dirname(backup), receiptPath = path.join(folder, `restore-verification-${suffix}.json`);
const logPath = path.join(folder, `restore-verification-${suffix}.log`);
const receipt = { startedAt: new Date().toISOString(), backupFile: backup,
  scope: 'Disposable local database; no writes to the application database', status: 'running', originalDatabaseWrites: 0 };
const save = () => fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
function omitSessionReplicationControls() {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  const emit = (stream, line) => {
    if (/^SET (?:@MYSQLDUMP_TEMP_LOG_BIN\s*=\s*@@SESSION\.SQL_LOG_BIN|@@SESSION\.SQL_LOG_BIN\s*=\s*(?:0|@MYSQLDUMP_TEMP_LOG_BIN));\s*$/.test(line)) {
      receipt.omittedSessionReplicationControls = (receipt.omittedSessionReplicationControls || 0) + 1;
    } else stream.push(line + '\n');
  };
  return new Transform({
    transform(chunk, encoding, callback) {
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n'); buffer = lines.pop();
      for (const line of lines) emit(this, line);
      callback();
    },
    flush(callback) { buffer += decoder.end(); if (buffer) emit(this, buffer); callback(); },
  });
}
save();
const admin = await mysql.createConnection(connection);
let restored, createdDatabase = false, createdUser = false;
try {
  const protectedBefore = await protectedDataFingerprint(admin);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(backup)) hash.update(chunk);
  receipt.backupSha256 = hash.digest('hex');
  const [sourceTables] = await admin.query('SHOW FULL TABLES WHERE Table_type = \'BASE TABLE\'');
  const tables = sourceTables.map(row => Object.values(row)[0]).sort();
  if (tables.some(table => !/^[A-Za-z0-9_]+$/.test(table))) throw new Error('Unexpected table identifier');
  const counts = {};
  for (const table of tables) {
    const [[row]] = await admin.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
    counts[table] = Number(row.n);
  }
  await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  createdDatabase = true;
  await admin.query(`CREATE USER '${user}'@'localhost' IDENTIFIED BY '${password}'`);
  createdUser = true;
  await admin.query(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO '${user}'@'localhost'`);
  restored = await mysql.createConnection({ ...connection, user, password, database });
  let denied = false;
  try { await restored.query(`SELECT id FROM \`${connection.database}\`.users LIMIT 1`); }
  catch (error) { denied = ['ER_TABLEACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR'].includes(error.code); }
  if (!denied) throw new Error('Restore principal could access source database');
  receipt.sourceAccessDenied = true;
  const log = fs.openSync(logPath, 'wx', 0o600);
  let code;
  try {
    const child = spawn(process.env.MYSQL_BIN || 'mysql', ['--binary-mode', '--host', connection.host,
      '--port', String(connection.port), '--user', user, database], {
      env: { ...process.env, MYSQL_PWD: password }, stdio: ['pipe', log, log],
    });
    const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    // The disposable account keeps database-scoped privileges. Replication
    // controls need global privileges and are irrelevant to an isolated restore.
    const streamed = pipeline(fs.createReadStream(backup), createGunzip(), omitSessionReplicationControls(), child.stdin);
    const results = await Promise.allSettled([closed, streamed]);
    if (results.some(result => result.status === 'rejected')) throw new Error('Restore stream failed; inspect private log');
    code = results[0].value;
  } finally { fs.closeSync(log); }
  if (code !== 0) throw new Error('Restore command failed; inspect private log');
  const [restoredTables] = await restored.query('SHOW FULL TABLES WHERE Table_type = \'BASE TABLE\'');
  const actual = restoredTables.map(row => Object.values(row)[0]).sort();
  if (JSON.stringify(actual) !== JSON.stringify(tables)) throw new Error('Restored table inventory differs');
  receipt.tableCount = tables.length;
  receipt.tableChecks = [];
  for (const table of tables) {
    const [[row]] = await restored.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
    const [health] = await restored.query(`CHECK TABLE \`${table}\` QUICK`);
    if (!health.some(item => item.Msg_type === 'status' && item.Msg_text === 'OK')) throw new Error('Restored table health check failed');
    receipt.tableChecks.push({ table, restoredRows: Number(row.n), sourceRowsAtVerificationStart: counts[table], rowCountMatches: Number(row.n) === counts[table] });
  }
  const required = ['users', 'customers', 'customer_contacts', 'leads', 'mail_messages', '_prisma_migrations'];
  const core = receipt.tableChecks.filter(row => required.includes(row.table));
  if (core.length !== required.length || core.some(row => !row.rowCountMatches)) throw new Error('Core data counts differ; inspect receipt before rollout');
  const restoredProtected = await protectedDataFingerprint(restored);
  if (protectedBefore.digest !== restoredProtected.digest) throw new Error('Restored protected business rows differ');
  receipt.protectedDataDigest = restoredProtected.digest;
  receipt.nonCoreCountDifferences = receipt.tableChecks.filter(row => !row.rowCountMatches).map(row => row.table);
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.code || error.message;
  process.exitCode = 1;
} finally {
  if (restored) await restored.end();
  if (createdDatabase) await admin.query(`DROP DATABASE \`${database}\``);
  if (createdUser) await admin.query(`DROP USER '${user}'@'localhost'`);
  await admin.end();
  receipt.temporaryDatabaseAndUserRemoved = true;
  receipt.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ status: receipt.status, tableCount: receipt.tableCount,
    sourceAccessDenied: receipt.sourceAccessDenied, cleanupVerified: true, receiptPath }));
  release();
}
