// Defaults to READ ONLY. Application requires an explicit owner and reviewed private plan.
import './website-test-loader.mjs';
import { root } from './website-test-loader.mjs';
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import { parseArgs } from 'node:util';
import { maintenanceGate } from './operation-policy.mjs';
// The loader's resolve/transpile hooks must be registered before linking TS.
// Static imports are linked before its side effect runs under Node 24.
const [{ planWebsiteBackfill, applyWebsiteBackfill }, { websiteHash }, { websiteId }] = await Promise.all([
 import('../src/lib/website-lead-backfill.ts'), import('../src/lib/website-lead-ingest.ts'), import('../src/lib/website-leads.ts'),
]);
const { values } = parseArgs({ options: { 'owner-id': { type: 'string' }, 'plan-output': { type: 'string' },
 'plan-file': { type: 'string' }, 'plan-sha': { type: 'string' }, apply: { type: 'boolean', default: false } } });
let db, prisma;
try {
 process.umask(0o077);
 const ownerId = BigInt(websiteId.parse(values['owner-id']));
 const env = {};
 for (const name of ['.env', '.env.local']) { const file = path.join(root, name); if (fs.existsSync(file)) Object.assign(env, dotenv.parse(fs.readFileSync(file))); }
 const url = new URL(env.DATABASE_URL);
 if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Only local database is supported');
 const databaseIdentity = websiteHash({ host: url.hostname, port: url.port || '3306', database: url.pathname });
 if (!values.apply) {
  if (values['plan-file'] || values['plan-sha']) throw Error('Use plan-output for read-only planning');
  db = await mysql.createConnection({ host: url.hostname, port: Number(url.port) || 3306, user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), supportBigNumbers: true, bigNumberStrings: true, timezone: 'Z' });
  await db.query('SET TRANSACTION READ ONLY'); await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  const [rows] = await db.execute("SELECT id,user_id AS userId,source_type AS sourceType,lead_no AS leadNo,remark,updated_at AS updatedAt,deleted_at AS deletedAt FROM leads WHERE user_id=? AND source_type='website' ORDER BY id", [ownerId.toString()]);
  const plan = { ...planWebsiteBackfill(rows.map(r => ({ ...r, id: BigInt(r.id), userId: BigInt(r.userId) })), ownerId), databaseIdentity };
  await db.rollback();
  if (values['plan-output']) fs.writeFileSync(values['plan-output'], JSON.stringify(plan, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ dryRun: true, eligible: plan.entries.length, rejected: plan.rejected.length, planSha: websiteHash(plan), planSaved: Boolean(values['plan-output']), businessWrites: 0 }));
 } else {
  if (!values['plan-file'] || !values['plan-sha'] || values['plan-output']) throw Error('Apply requires plan-file and exact reviewed plan-sha');
  if (fs.statSync(values['plan-file']).mode & 0o077) throw Error('Plan must be private');
  const plan = JSON.parse(fs.readFileSync(values['plan-file'], 'utf8'));
  if (websiteHash(plan) !== values['plan-sha'] || plan.databaseIdentity !== databaseIdentity || plan.ownerId !== ownerId.toString() || plan.version !== 1 || !Array.isArray(plan.entries) || plan.rejected.length) throw Error('Reviewed plan scope or fingerprint mismatch');
  process.env.DATABASE_URL = url.href;
  const release = await maintenanceGate("website-backfill", { inputs: [values['plan-file']], details: { ownerId: ownerId.toString(), planSha: values['plan-sha'] } });
  if (!release) process.exit(0);
  try {
  ({ prisma } = await import('../src/lib/prisma.ts'));
  let created = 0;
  for (const entry of plan.entries) created += Number((await applyWebsiteBackfill(prisma, ownerId, entry)).created);
  console.log(JSON.stringify({ applied: true, checked: plan.entries.length, sourcesCreated: created, historicalLeadIdsPreserved: true, qualificationEventsCreated: 0 }));
  } finally { release(); }
 }
} catch (error) { console.error(error?.code || 'website_backfill_failed'); process.exitCode = 2; }
finally { await db?.end(); await prisma?.$disconnect(); }
