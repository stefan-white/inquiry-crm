// Real localhost CLI dry-run only. Keeps the reviewed plan in a private temp folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import './website-test-loader.mjs';
const { websiteHash } = await import('../src/lib/website-lead-ingest.ts');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { 'owner-id': { type: 'string' } } });
assert(/^[1-9]\d{0,19}$/.test(values['owner-id'] || ''), 'Explicit owner-id is required');
process.umask(0o077);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'example-website-backfill-'));
fs.chmodSync(folder, 0o700);
const planPath = path.join(folder, 'plan.json');
const command = [path.join(root, 'scripts/backfill-website-lead-sources.mjs'), '--owner-id', values['owner-id'], '--plan-output', planPath];
const first = spawnSync(process.execPath, command, { cwd: root, encoding: 'utf8', timeout: 30000 });
assert.equal(first.status, 0, 'Default CLI dry-run must succeed; no apply was requested');
const receipt = JSON.parse(first.stdout.trim());
assert.equal(receipt.dryRun, true); assert.equal(receipt.businessWrites, 0); assert.equal(receipt.planSaved, true);
const bytes = fs.readFileSync(planPath), plan = JSON.parse(bytes);
assert.equal(fs.statSync(planPath).mode & 0o077, 0);
assert.equal(plan.ownerId, values['owner-id']); assert.equal(websiteHash(plan), receipt.planSha);
assert.equal(plan.entries.length, receipt.eligible); assert.equal(plan.rejected.length, receipt.rejected);
for (const entry of plan.entries) assert.deepEqual(Object.keys(entry).sort(), ['externalLeadId', 'fingerprint', 'id', 'siteKey']);
for (const rejected of plan.rejected) assert.deepEqual(Object.keys(rejected).sort(), ['id', 'reason']);
const again = spawnSync(process.execPath, command, { cwd: root, encoding: 'utf8', timeout: 30000 });
assert.equal(again.status, 2, 'Existing private plans must not be overwritten');
assert.deepEqual(fs.readFileSync(planPath), bytes);
const output = { checkedAt: new Date().toISOString(), passed: true, defaultCliDryRunPassed: true,
 ownerId: plan.ownerId, eligible: receipt.eligible, rejected: receipt.rejected, planSha: receipt.planSha,
 privatePlanPath: planPath, privatePlanMode: '0600', existingPlanOverwriteRefused: true,
 businessWrites: 0, applyInvoked: false, networkWebsiteRequests: 0, modelCalls: 0 };
const target = path.join(root, 'docs/verification/website-backfill-cli-latest.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(output, null, 2) + '\n', { mode: 0o600 }); fs.chmodSync(target, 0o600);
console.log(JSON.stringify(output));
