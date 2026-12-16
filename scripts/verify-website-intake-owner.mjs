// Fresh standalone process; actual routes/helpers with FakeDb only.
// No .env, SQL connection, network, CRM business writes, or receipt-file changes.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const checks = [];
let currentCheck = 'fresh-process isolation';
const counts = { ownerReads: 0, transactions: 0, sourceReads: 0, leadReads: 0, writes: 0 };
let user = { id: 4n, role: 'user', status: 1, deletedAt: null };
let lead = { id: 9n, userId: 4n, sourceType: 'website', deletedAt: null };
let saved;
let ownerReadFailure = false;
const resetCounts = () => { for (const key of Object.keys(counts)) counts[key] = 0; };
const match = (row, where) => row && Object.entries(where).every(([key, value]) => row[key] === value);
const forbiddenWrite = async () => { counts.writes++; throw new Error('synthetic_write_forbidden'); };
const tx = {
  async $queryRaw(strings, ...values) {
    counts.ownerReads++;
    const sql = strings.join('?');
    // The actual SQL guard must constrain every active-owner property.
    assert.match(sql, /WHERE id=\? AND role='user' AND status=1 AND deleted_at IS NULL FOR UPDATE/);
    const ownerId = values[0];
    return match(user, { id: ownerId, role: 'user', status: 1, deletedAt: null }) ? [{ id: user.id }] : [];
  },
  websiteLeadSource: {
    async findUnique({ where }) {
      counts.sourceReads++;
      assert.ok(where.ownerId_siteKey_externalLeadId);
      return match(saved, where.ownerId_siteKey_externalLeadId) ? saved : null;
    },
    create: forbiddenWrite, update: forbiddenWrite, delete: forbiddenWrite,
  },
  lead: {
    async findFirst({ where }) {
      counts.leadReads++;
      return match(lead, where) ? { id: lead.id } : null;
    },
    async findMany() { throw new Error('unexpected_legacy_read'); },
    create: forbiddenWrite, update: forbiddenWrite, delete: forbiddenWrite,
  },
};
const fakeDb = {
  user: {
    async findFirst({ where }) {
      counts.ownerReads++;
      if (ownerReadFailure) throw new Error('SYNTHETIC_PRIVATE_READ_ERROR');
      return match(user, where) ? { id: user.id } : null;
    },
  },
  async $transaction(callback) { counts.transactions++; return callback(tx); },
};

try {
  // Never import this fixture into an existing app/runner process.
  assert.ok(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url);
  assert.equal(globalThis.prisma, undefined);
  globalThis.fetch = async () => { throw new Error('network_forbidden'); };
  globalThis.prisma = fakeDb;
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'mysql://synthetic-forbidden:synthetic@127.0.0.1:1/synthetic_forbidden';
  process.env.WEBSITE_LEAD_INGEST_TOKEN = 'synthetic-owner-verification-token';
  process.env.WEBSITE_LEAD_OWNER_USER_ID = '4';
  await import('./website-test-loader.mjs');
  globalThis.prismaGeneratedWith = (await import('../src/generated/prisma/client.ts')).PrismaClient;
  const { prisma } = await import('../src/lib/prisma.ts');
  assert.equal(prisma, fakeDb, 'actual routes must retain the injected fake before any query');
  const { NextRequest } = await import('next/server.js');
  const { authorizeWebsite } = await import('../src/lib/website-lead-http.ts');
  const { WebsiteLeadSchema, normalizeWebsiteSource, websiteHash } = await import('../src/lib/website-lead-ingest.ts');
  const intake = await import('../src/app/api/integrations/website/leads/route.ts');
  const health = await import('../src/app/api/integrations/website/health/route.ts');
  checks.push(currentCheck);

  const parsed = WebsiteLeadSchema.parse({
    leadId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', source: 'synthetic-owner-test',
    name: 'Synthetic Person', email: 'synthetic@example.invalid',
    message: 'Synthetic request for pure FakeDb verification only.',
    pageUrl: 'https://www.equipment.example.invalid/synthetic?utm_source=demo#discard',
  });
  const normalized = normalizeWebsiteSource(parsed);
  const hash = websiteHash({ ...parsed, leadId: parsed.leadId.toLowerCase(),
    pageUrl: normalized.pageUrl || undefined, siteKey: normalized.siteKey, utm: normalized.utm });
  saved = { id: 8n, ownerId: 4n, externalLeadId: parsed.leadId,
    siteKey: normalized.siteKey, leadId: 9n, payloadHash: hash };
  const request = (method = 'POST', expected, authorization = 'Bearer synthetic-owner-verification-token', body = parsed) => {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (authorization !== null) headers.set('authorization', authorization);
    if (expected !== undefined) headers.set('x-website-expected-owner', expected);
    return new NextRequest('http://127.0.0.1:3000/api/integrations/website/' + (method === 'GET' ? 'health' : 'leads'),
      { method, headers, ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
  };
  const decode = async response => {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(response.headers.get('content-type')?.startsWith('application/json'));
    return { status: response.status, body: await response.json() };
  };
  const run = async (name, fn) => { currentCheck = name; resetCounts(); await fn(); assert.equal(counts.writes, 0); checks.push(name); };
  const rejectedBeforeRead = async (expected, authorization, status, code) => {
    const req = request('POST', expected, authorization, '{invalid body never parsed');
    const result = await decode(await intake.POST(req));
    assert.equal(result.status, status);
    assert.deepEqual(result.body, { ok: false, error: code });
    assert.equal(req.bodyUsed, false);
    assert.deepEqual(counts, { ownerReads: 0, transactions: 0, sourceReads: 0, leadReads: 0, writes: 0 });
  };
  await run('unauthenticated request hides owner mismatch and never reads body or DB', async () => {
    await rejectedBeforeRead('5', null, 401, 'unauthorized');
    const h = await decode(await health.GET(request('GET', '5', null)));
    assert.equal(h.status, 401); assert.deepEqual(h.body, { ok: false, error: 'unauthorized' });
    assert.equal(counts.ownerReads, 0);
  });
  await run('wrong token is rejected before expected owner or body processing', async () => {
    await rejectedBeforeRead('18446744073709551616', 'Bearer synthetic-invalid-token', 401, 'unauthorized');
  });
  await run('old client without owner header remains compatible', async () => {
    assert.equal(authorizeWebsite(request()), 4n);
    const result = await decode(await intake.POST(request()));
    assert.equal(result.status, 200); assert.equal(result.body.created, false);
    assert.equal(result.body.id, '9'); assert.equal(result.body.sourceId, '8');
  });
  await run('correct expected owner permits matching website replay without writes', async () => {
    assert.equal(authorizeWebsite(request('POST', '4')), 4n);
    const result = await decode(await intake.POST(request('POST', '4')));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ok: true, created: false, id: '9', sourceId: '8',
      websiteLeadId: parsed.leadId, siteKey: normalized.siteKey });
    assert.equal(counts.transactions, 1); assert.equal(counts.sourceReads, 1); assert.equal(counts.leadReads, 1);
  });
  for (const [label, expected] of [
    ['wrong owner', '5'], ['zero', '0'], ['leading zero', '04'],
    ['uint64 overflow', '18446744073709551616'], ['empty', ''],
    ['negative', '-4'], ['nondecimal', '4x'], ['combined duplicate', '4, 4'],
  ]) await run(`${label} owner header is rejected before body and DB`, async () => {
    await rejectedBeforeRead(expected, 'Bearer synthetic-owner-verification-token', 409, 'integration_owner_changed');
  });
  await run('uint64 maximum header is accepted without numeric precision loss', async () => {
    process.env.WEBSITE_LEAD_OWNER_USER_ID = '18446744073709551615';
    assert.equal(authorizeWebsite(request('POST', '18446744073709551615')), 18446744073709551615n);
    process.env.WEBSITE_LEAD_OWNER_USER_ID = '4';
  });
  await run('health returns actual active owner and negotiated capability with no-store', async () => {
    const result = await decode(await health.GET(request('GET', '4')));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ok: true, ownerId: '4', capabilities: ['expected-owner-v1'] });
    assert.equal(counts.ownerReads, 1); assert.equal(counts.transactions, 0);
    const compatible = await decode(await health.GET(request('GET')));
    assert.deepEqual(compatible.body, result.body);
  });
  await run('changed service owner reports current identity and rejects stale expected owner', async () => {
    process.env.WEBSITE_LEAD_OWNER_USER_ID = '5'; user = { ...user, id: 5n };
    const current = await decode(await health.GET(request('GET')));
    assert.equal(current.status, 200); assert.equal(current.body.ownerId, '5');
    resetCounts();
    const rejected = await decode(await health.GET(request('GET', '4')));
    assert.equal(rejected.status, 409); assert.deepEqual(rejected.body, { ok: false, error: 'integration_owner_changed' });
    assert.equal(counts.ownerReads, 0);
    await rejectedBeforeRead('4', 'Bearer synthetic-owner-verification-token', 409, 'integration_owner_changed');
    process.env.WEBSITE_LEAD_OWNER_USER_ID = '4'; user = { ...user, id: 4n };
  });
  for (const [label, invalid] of [
    ['inactive', { id: 4n, role: 'user', status: 0, deletedAt: null }],
    ['deleted', { id: 4n, role: 'user', status: 1, deletedAt: new Date('2026-10-10T00:00:00Z') }],
    ['wrong role', { id: 4n, role: 'admin', status: 1, deletedAt: null }],
    ['missing', null],
  ]) await run(`${label} owner health and intake fail without source or write access`, async () => {
    user = invalid;
    const h = await decode(await health.GET(request('GET', '4')));
    assert.equal(h.status, 503); assert.deepEqual(h.body, { ok: false });
    const posted = await decode(await intake.POST(request('POST', '4')));
    assert.equal(posted.status, 503); assert.equal(posted.body.error, 'integration_owner_unavailable');
    assert.equal(counts.sourceReads, 0); assert.equal(counts.leadReads, 0);
    user = { id: 4n, role: 'user', status: 1, deletedAt: null };
  });
  await run('old-runtime health fixture cannot establish expected-owner support', async () => {
    // Contract-only fixture: no old server, network or actual runner is invoked.
    const usable = (status, body) => status === 200 && body?.ok === true && body.ownerId === '4'
      && Array.isArray(body.capabilities) && body.capabilities.includes('expected-owner-v1');
    const current = await decode(await health.GET(request('GET', '4')));
    assert.equal(usable(current.status, current.body), true);
    assert.equal(usable(200, { ok: true }), false);
    assert.equal(usable(200, { ok: true, ownerId: '4' }), false);
    assert.equal(usable(200, { ok: true, ownerId: '5', capabilities: ['expected-owner-v1'] }), false);
    assert.equal(usable(503, { ok: false }), false);
  });
  await run('health read failure returns safe error without private exception', async () => {
    ownerReadFailure = true;
    const h = await decode(await health.GET(request('GET', '4')));
    assert.equal(h.status, 503); assert.deepEqual(h.body, { ok: false, error: 'integration_unavailable' });
    ownerReadFailure = false;
  });
  for (const [label, removed] of [
    ['mail source', { id: 9n, userId: 4n, sourceType: 'mail', deletedAt: null }],
    ['soft deleted', { id: 9n, userId: 4n, sourceType: 'website', deletedAt: new Date('2026-10-10T00:00:00Z') }],
    ['transferred', { id: 9n, userId: 5n, sourceType: 'website', deletedAt: null }],
    ['missing', null],
  ]) await run(`${label} lead cannot replay a matching receipt`, async () => {
    lead = removed;
    const result = await decode(await intake.POST(request('POST', '4')));
    assert.equal(result.status, 410); assert.deepEqual(result.body, { ok: false, error: 'source_deleted_or_transferred' });
    lead = { id: 9n, userId: 4n, sourceType: 'website', deletedAt: null };
  });
  await run('matched website replay still succeeds after rejected removal cases', async () => {
    const result = await decode(await intake.POST(request('POST', '4')));
    assert.equal(result.status, 200); assert.equal(result.body.created, false);
  });
  process.stdout.write(`${JSON.stringify({ passed: true, checks: checks.length,
    scope: 'fresh-process actual routes with FakeDb and NextRequest only',
    networkRequests: 0, realDatabaseConnections: 0, businessWrites: 0 })}\n`);
} catch {
  process.exitCode = 1;
  // Even unexpected failures do not print payloads, env, tokens or exception text.
  process.stdout.write(`${JSON.stringify({ passed: false, checks: checks.length,
    failedCheck: currentCheck, error: 'synthetic_regression_failed',
    networkRequests: 0, realDatabaseConnections: 0, businessWrites: 0 })}\n`);
}
