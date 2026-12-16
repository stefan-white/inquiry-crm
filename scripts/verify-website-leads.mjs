import { migrateWebsiteFixture, websiteFixtureAccount } from "./website-fixture-schema.mjs";
// Real handlers, isolated DB + DB-scoped synthetic user. Loopback synthetic HTTP only; no external network/model/website requests.
import './website-test-loader.mjs';
import { root } from './website-test-loader.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import { fixtureDatabase, verifyFixtureServer } from './candidate-guard.mjs';
const source = fixtureDatabase(process.env.CRM_CORE_TEST_DATABASE_URL);
assert(['localhost', '127.0.0.1'].includes(source.hostname));
assert(/^\w+$/.test(source.pathname.slice(1)));
const suffix = `${Date.now()}_${randomBytes(3).toString('hex')}`;
const database = `crm_website_test_${suffix}`, user = `web_test_${randomBytes(5).toString('hex')}`, password = randomBytes(32).toString('hex');
const admin = await mysql.createConnection({ host: source.hostname, port: Number(source.port) || 3306, user: decodeURIComponent(source.username), password: decodeURIComponent(source.password), database: source.pathname.slice(1), multipleStatements: true });
try { await verifyFixtureServer(admin); } catch (error) { await admin.end(); throw error; }
const fixtureAccount = await websiteFixtureAccount(admin, user);
let setup, db; const checks = [];
const receipt = { startedAt: new Date().toISOString(), scope: 'isolated temporary local database and synthetic identities only', checks, modelCalls: 0, websiteRequests: 0, productionBusinessWrites: 0 };
const check = (name, fn) => { fn(); checks.push(name); };
try {
 await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
 setup = await mysql.createConnection({ host: source.hostname, port: Number(source.port) || 3306, user: decodeURIComponent(source.username), password: decodeURIComponent(source.password), database, multipleStatements: true });
 await migrateWebsiteFixture(setup,root,database);
 await admin.query(`CREATE USER ${fixtureAccount} IDENTIFIED BY '${password}'`);
 await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${database}\`.* TO ${fixtureAccount}`);
 const target = new URL(source); target.pathname = '/' + database; target.username = user; target.password = password;
 process.env.DATABASE_URL = target.href; process.env.JWT_SECRET = randomBytes(32).toString('hex'); process.env.WEBSITE_LEAD_INGEST_TOKEN = randomBytes(32).toString('hex');
 ({ prisma: db } = await import('../src/lib/prisma.ts'));
 await assert.rejects(db.$queryRawUnsafe(`SELECT id FROM \`${source.pathname.slice(1)}\`.users LIMIT 1`)); checks.push('restricted test principal cannot access main DB');
 const owner = await db.user.create({ data: { username: 'website-synthetic-owner', email: 'owner@example.test', passwordHash: 'no-login' } });
 const receiver = await db.user.create({ data: { username: 'website-synthetic-receiver', email: 'receiver@example.test', passwordHash: 'no-login' } });
 const outsider = await db.user.create({ data: { username: 'website-synthetic-outsider', email: 'outsider@example.test', passwordHash: 'no-login' } });
 process.env.WEBSITE_LEAD_OWNER_USER_ID = owner.id.toString();
 const ingest = await import('../src/app/api/integrations/website/leads/route.ts');
 const statuses = await import('../src/app/api/integrations/website/lead-statuses/route.ts');
 const review = await import('../src/app/api/website-leads/[id]/qualification/route.ts');
 const util = await import('../src/lib/website-lead-ingest.ts');
 const service = await import('../src/lib/website-leads.ts');
 const backfill = await import('../src/lib/website-lead-backfill.ts');
 const { createUserToken } = await import('../src/lib/auth.ts');
 const { NextRequest } = await import('next/server.js');
 const token = async who => createUserToken({ userId: who.id.toString(), username: who.username, email: who.email, role: 'user' });
 const ownerToken = await token(owner), receiverToken = await token(receiver), outsiderToken = await token(outsider);
 const headers = { authorization: 'Bearer ' + process.env.WEBSITE_LEAD_INGEST_TOKEN, 'content-type': 'application/json' };
 const decode = async res => ({ status: res.status, body: await res.json() });
 const post = async payload => decode(await ingest.POST(new NextRequest('http://localhost/api/integrations/website/leads', { method: 'POST', headers, body: JSON.stringify(payload) })));
 const get = async (query = '', legacy = false) => decode(await (legacy ? statuses : ingest).GET(new NextRequest('http://localhost/api/integrations/website/leads?' + query, { headers })));
 const qualify = async (id, payload, cookie = ownerToken, origin) => decode(await review.POST(new NextRequest('http://localhost/api/website-leads/' + id + '/qualification', { method: 'POST', headers: { ...headers, ...(cookie ? { cookie: 'crm_user_token=' + cookie } : {}), ...(origin ? { origin } : {}) }, body: JSON.stringify(payload) }), { params: Promise.resolve({ id }) }));
 const readReview = async (id, query = '', cookie = ownerToken) => decode(await review.GET(new NextRequest('http://localhost/api/website-leads/' + id + '/qualification' + (query ? '?' + query : ''), { headers: { ...headers, ...(cookie ? { cookie: 'crm_user_token=' + cookie } : {}) } }), { params: Promise.resolve({ id }) }));
 const base = { leadId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', source: 'synthetic-verification', name: 'Synthetic Visitor', email: 'buyer@example.test', company: 'SYNTHETIC ONLY', message: 'Synthetic website requirement for isolated verification.', pageUrl: 'https://www.equipment.example.invalid/line?token=private&email=private&utm_source=campaign#private', productId: 'product-one', caseId: 'case-two' };
 // Drive two concurrent HTTP requests through real handlers. Drop the creating response
 // after commit; the duplicate and the subsequent replay must recover its original id.
 let postCommitId;
 const loopback = createServer(async (req, res) => {
   try {
     const parts=[]; for await (const part of req) parts.push(part);
     const result = await post(JSON.parse(Buffer.concat(parts).toString('utf8')));
     if (result.status === 201) { postCommitId=result.body.id; res.destroy(); return; }
     res.writeHead(result.status, {'content-type':'application/json'}); res.end(JSON.stringify(result.body));
   } catch { res.writeHead(500); res.end(); }
 });
 await new Promise((resolve, reject) => loopback.once('error', reject).listen(0,'127.0.0.1',resolve));
 let id;
 try {
   const send = async payload => {
     const response = await fetch('http://127.0.0.1:'+loopback.address().port+'/leads', {
       method:'POST',body:JSON.stringify(payload),signal:AbortSignal.timeout(5000)});
     return decode(response);
   };
   const concurrent = await Promise.allSettled([send(base), send({...base,leadId:base.leadId.toUpperCase()})]);
   assert.equal(concurrent.filter(result=>result.status==='rejected' && result.reason instanceof TypeError).length,1);
   const duplicate=concurrent.find(result=>result.status==='fulfilled')?.value;
   assert.equal(duplicate?.status,200);assert(postCommitId);assert.equal(duplicate.body.id,postCommitId);
   id=postCommitId;
   checks.push('concurrent mixed-case UUID creates one stable lead');
   const replay=await send(base);assert.equal(replay.status,200);assert.equal(replay.body.id,id);
   assert.equal(await db.lead.count(),1);assert.equal(await db.websiteLeadSource.count(),1);
   checks.push('creating HTTP response lost after commit: duplicate and identical replay recover same id; one sales lead');
 } finally {
   loopback.closeAllConnections();
   await new Promise(resolve=>loopback.close(resolve));
 }
 const unreviewed = await readReview(id);
 check('human review page reads scoped original source without creating a decision', () => {
   assert.equal(unreviewed.status,200); assert.equal(unreviewed.body.qualification.version,0);
   assert.equal(unreviewed.body.qualification.reviewedAt,null); assert.equal(unreviewed.body.source.siteKey,'equipment.example.invalid');
   assert.equal(unreviewed.body.lead.companyName,'SYNTHETIC ONLY'); assert.equal(unreviewed.body.reviewerId,owner.id.toString());
 });
 assert.equal(await db.websiteLeadQualification.count(),0);
 assert.equal((await readReview(id,'',null)).status,401);
 assert.equal((await readReview(id,'',outsiderToken)).status,404);
 assert.equal((await readReview(id,'operationKey=short')).status,400);
 assert.equal((await readReview(id,'operationKey=synthetic-one&operationKey=synthetic-two')).status,400);
 assert.equal((await readReview(id,'extra=1')).status,400);
 checks.push('human review read rejects integration-only auth outsider and ambiguous parameters');
 assert.equal(await db.lead.count(),1); assert.equal(await db.websiteLeadSource.count(),1);
 const sourceRow = await db.websiteLeadSource.findUnique({ where: { leadId: BigInt(id) } });
 check('only UTM whitelist stored and separate product/case retained', () => { assert.equal(sourceRow.pageUrl,'https://equipment.example.invalid/line?utm_source=campaign'); assert.equal(sourceRow.domain,'equipment.example.invalid'); assert.equal(sourceRow.productId,'product-one'); assert.equal(sourceRow.caseId,'case-two'); });
 assert.equal((await post({ ...base, message: base.message + ' changed' })).body.error,'submission_payload_conflict'); checks.push('same source changed payload explicitly conflicts');
 for (const pageUrl of ['https://evil.example/path','https://user:pass@equipment.example.invalid/','ftp://equipment.example.invalid/','https://equipment.example.invalid/?utm_source=x&utm_source=y']) assert.equal((await post({ ...base, leadId: randomUUID(), pageUrl })).status,400);
 assert.equal((await post({ ...base, siteKey: 'primary.example.invalid' })).body.error,'source_site_mismatch');
 assert.equal((await post({ ...base, utm: { source: 'different' } })).body.error,'utm_conflict'); checks.push('bad origins credentials protocols and ambiguous UTM rejected');
 const v7 = '019a1111-2222-7333-8444-555555555555';
 const seven = await post({ ...base, leadId: v7 }); assert.equal(seven.status,201);
 check('v7 is accepted and extracted consistently', () => assert.equal(util.extractWebsiteLeadId('官网线索ID：' + v7),v7));
 const otherSite = await post({ ...base, pageUrl: 'https://primary.example.invalid/path' }); assert.equal(otherSite.status,201);
 process.env.WEBSITE_LEAD_OWNER_USER_ID = outsider.id.toString();
 const otherOwner = await post(base); assert.equal(otherOwner.status,201);
 assert.equal((await get()).body.items.length,1);
 process.env.WEBSITE_LEAD_OWNER_USER_ID = owner.id.toString(); checks.push('same UUID separated by owner/site and feed owner-scoped');
 await db.lead.update({ where: { id: BigInt(id) }, data: { stage: 'MQL', status: 'converted' } });
 let old = (await get('',true)).body.items.find(x=>x.crmLeadId===id);
 check('MQL conversion does not fabricate qualification or review time', () => { assert.equal(old.outcome,'pending'); assert.equal(old.reviewedAt,null); });
 const q = { operationKey: 'synthetic-review-one', expectedVersion: 0, outcome: 'qualified', reason: 'Synthetic actual review evidence', attribution: { status: 'verified', evidence: 'Synthetic controlled original form receipt' } };
 const foreignOrigin = new NextRequest('http://localhost/api/website-leads/' + id + '/qualification', {
   method: 'POST', headers: { cookie: 'crm_user_token=' + ownerToken, origin: 'https://foreign.example.invalid', 'content-type': 'application/json' },
   body: '{malformed body that must remain unread',
 });
 const rejectedOrigin = await decode(await review.POST(foreignOrigin, { params: Promise.resolve({ id }) }));
 assert.equal(rejectedOrigin.status, 403); assert.equal(rejectedOrigin.body.error, 'invalid_origin');
 assert.equal(foreignOrigin.bodyUsed, false);
 assert.equal((await readReview(id)).body.qualification.version, 0);
 checks.push('current wrapped qualification handler rejects foreign origin before parsing or recording a decision');
 assert.equal((await qualify(id,q,null)).status,401);
 assert.equal((await qualify(id,q,outsiderToken)).status,404);
 assert.equal((await qualify(id,q,ownerToken,'https://evil.example')).status,403);
 assert.equal((await qualify(id,{ ...q, reviewedAt:'2000-01-01T00:00:00Z' })).status,400); checks.push('integration token foreign user origin and spoofed review time cannot approve');
 assert.equal((await qualify(id,{ ...q, expectedReviewerId:receiver.id.toString() })).body.error,'reviewer_changed');
 assert.equal(await db.websiteLeadQualification.count(),0); checks.push('changed login identity cannot commit a page prepared for another reviewer');
 const [r1,r2] = await Promise.all([qualify(id,q),qualify(id,q)]);
 check('human review concurrent replay records one server-authored event', () => { assert.equal(r1.status,200,JSON.stringify(r1.body)); assert.equal(r2.status,200); assert.equal(r1.body.qualification.version,1); assert.notEqual(r1.body.replayed,r2.body.replayed); assert.equal(r1.body.qualification.reviewerId,owner.id.toString()); });
 assert.equal(await db.websiteLeadQualification.count(),1);
 const persisted = await readReview(id,'operationKey='+q.operationKey);
 assert.deepEqual(persisted.body.operation,r1.body.qualification);
 const absent = await readReview(id,'operationKey=synthetic-unknown-operation'); assert.equal(absent.body.operation,null);
 assert.equal(await db.websiteLeadQualification.count(),1);
 checks.push('unknown submission can reconcile its stable human receipt without writing');
 assert.equal((await qualify(id,{ ...q, reason:'Changed operation content' })).body.error,'review_operation_conflict');
 assert.equal((await qualify(id,{ ...q, operationKey:'synthetic-review-two' })).body.error,'review_version_conflict'); checks.push('review operation and optimistic version conflicts rejected');
 await db.lead.update({ where:{id:BigInt(id)},data:{ receiverId:receiver.id, remark:'Human metadata edit does not change review time' } });
 assert.equal((await readReview(id,'',receiverToken)).status,200);
 assert.equal((await readReview(id,'operationKey='+q.operationKey,receiverToken)).body.error,'review_operation_conflict');
 checks.push('current receiver can read review but cannot claim another reviewers receipt');
 const received = await qualify(id,{ ...q, operationKey:'synthetic-receiver-review', expectedVersion:1, outcome:'pending' },receiverToken); assert.equal(received.status,200,JSON.stringify(received.body));
 await db.user.update({ where:{id:receiver.id},data:{status:0} });
 assert.equal((await readReview(id,'',receiverToken)).status,401);
 assert.equal((await qualify(id,{ ...q, operationKey:'synthetic-disabled-review', expectedVersion:2 },receiverToken)).status,401); checks.push('current receiver can review but disabled user cannot');
 await service.websiteLeadFeed(db,owner.id,new URLSearchParams());
 old=(await get('',true)).body.items.find(x=>x.crmLeadId===id);
 assert.equal(old.reviewedAt,received.body.qualification.reviewedAt); checks.push('compatibility statuses use genuine human timestamp and version');
 const legacyUuid='cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa';
 const legacy = await db.lead.create({ data:{ userId:owner.id,receiverId:owner.id,sourceType:'website',leadNo:util.buildWebsiteLeadNo(legacyUuid),title:'SYNTHETIC LEGACY',remark:util.buildWebsiteLeadRemark({ ...base,leadId:legacyUuid,pageUrl:'https://equipment.example.invalid/old?token=drop&utm_campaign=historic' }) } });
 const pre = await db.lead.findUnique({where:{id:legacy.id}});
 const pendingLegacy=(await get('',true)).body.items.find(x=>x.crmLeadId===legacy.id.toString());
 assert.equal(pendingLegacy.outcome,'pending');assert.equal(pendingLegacy.reviewedAt,null);checks.push('unbackfilled historical UUID remains visible as unreviewed in compatibility feed');
 const planned = backfill.planWebsiteBackfill([pre],owner.id);
 assert.equal(planned.entries.length,1); assert.equal(await db.websiteLeadSource.count({where:{leadId:legacy.id}}),0);
 assert.equal((await post({ ...base,leadId:legacyUuid })).body.error,'legacy_source_requires_backfill');
 await backfill.applyWebsiteBackfill(db,owner.id,planned.entries[0]);
 assert.equal((await backfill.applyWebsiteBackfill(db,owner.id,planned.entries[0])).created,false);
 assert.deepEqual(await db.lead.findUnique({where:{id:legacy.id}}),pre); checks.push('controlled dry-run/backfill preserves exact historical lead and id');
 assert.equal((await post({ ...base,leadId:legacyUuid })).body.error,'legacy_payload_unverifiable');
 await db.lead.update({where:{id:legacy.id},data:{remark:'Changed after plan'}});
 await assert.rejects(backfill.applyWebsiteBackfill(db,owner.id,planned.entries[0]),e=>e.code==='backfill_source_changed'); checks.push('backfill cannot invent payload equivalence or accept stale plan');
 assert.equal((await get('limit=1&limit=2')).status,400);
 assert.equal((await get('limit=101')).status,400);
 const firstPage=(await get('limit=1')).body; assert(firstPage.nextCursor);
 assert.equal((await get('siteKey=primary.example.invalid&cursor='+firstPage.nextCursor)).body.error,'cursor_scope_mismatch');
 process.env.WEBSITE_LEAD_OWNER_USER_ID=outsider.id.toString(); assert.equal((await get('cursor='+firstPage.nextCursor)).body.error,'cursor_scope_mismatch'); process.env.WEBSITE_LEAD_OWNER_USER_ID=owner.id.toString(); checks.push('pagination validates size duplicate params and owner/site cursor scope');
 const stamp=new Date('2026-09-01T00:00:00Z');
 await db.lead.createMany({data:Array.from({length:1005},(_,i)=>({userId:owner.id,sourceType:'website',leadNo:'SYNTHETIC-PAGE-'+i,title:'SYNTHETIC PAGINATION',updatedAt:stamp}))});
 const bulk=await db.lead.findMany({where:{leadNo:{startsWith:'SYNTHETIC-PAGE-'}},select:{id:true}});
 await db.websiteLeadSource.createMany({data:bulk.map((r,i)=>({ownerId:owner.id,siteKey:'equipment.example.invalid',externalLeadId:`bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12,'0')}`,leadId:r.id,source:'synthetic',updatedAt:stamp}))});
 let cursor='',more=true,seen=new Set();
 while(more){const page=(await get('limit=100'+(cursor?'&cursor='+cursor:''))).body;assert(page.ok,JSON.stringify(page));for(const row of page.items){assert(!seen.has(row.sourceId),'duplicate boundary row');seen.add(row.sourceId)}cursor=page.nextCursor;more=page.hasMore;}
 assert.equal(seen.size,await db.websiteLeadSource.count({where:{ownerId:owner.id}})); checks.push('over 1000 sources with identical timestamps paginate without omissions or duplicates');
 await db.lead.update({where:{id:BigInt(seven.body.id)},data:{deletedAt:new Date(),updatedAt:new Date(Date.now()+1000)}});
 let delta=(await get('cursor='+cursor)).body.items;assert(delta.some(x=>x.crmLeadId===seven.body.id&&x.deletedAt)); checks.push('soft deletion exported after prior cursor');
 await db.lead.update({where:{id:BigInt(otherSite.body.id)},data:{userId:outsider.id,updatedAt:new Date(Date.now()+2000)}});
 delta=(await get('cursor='+cursor)).body.items;const removed=delta.find(x=>x.crmLeadId===otherSite.body.id);assert.equal(removed.deletionReason,'out_of_scope');assert.equal(removed.pageUrl,null);checks.push('owner transfer emits redacted scope-removal tombstone');
 const publicFeed=JSON.stringify((await get()).body);
 assert(!publicFeed.includes(base.email));assert(!publicFeed.includes(base.message));checks.push('source feed omits customer message and contact fields');
 receipt.passed=true;
} catch (error) {
 receipt.passed=false;receipt.error=error instanceof assert.AssertionError?error.message:(error?.code||error?.name||'verification_error');
 console.error(receipt.error); process.exitCode=1;
} finally {
 await db?.$disconnect();await setup?.end();
 await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
 await admin.query(`DROP USER IF EXISTS ${fixtureAccount}`);
 await admin.end();receipt.cleanedTemporaryDatabase=true;receipt.cleanedTemporaryUser=true;receipt.finishedAt=new Date().toISOString();
 const output=path.join(root,'docs/verification/website-leads-test-latest.json');fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
 console.log(JSON.stringify({passed:receipt.passed,checks:checks.length,temporaryDatabaseRemoved:true,temporaryUserRemoved:true,productionBusinessWrites:0,receipt:path.relative(root,output)}));
}
