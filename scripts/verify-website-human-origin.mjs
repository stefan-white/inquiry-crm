// Pure synthetic NextRequest/helper checks. No DB, credentials, network or models.
import './website-test-loader.mjs';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server.js';
const { authorizeWebsiteHumanOrigin } = await import('../src/lib/website-lead-http.ts');

const checks = [];
const request = (url, host, origin, extra = {}) => new NextRequest(url, {
  method: 'POST', headers: { ...(host === null ? {} : { host }),
    ...(origin === null ? {} : { origin }), ...extra },
});
const accept = (name, req) => { assert.doesNotThrow(() => authorizeWebsiteHumanOrigin(req), name); checks.push(name); };
const reject = (name, req) => {
  assert.throws(() => authorizeWebsiteHumanOrigin(req), error => error.code === 'invalid_origin' && error.status === 403, name);
  checks.push(name);
};
const localUrl = 'http://127.0.0.1:3000/api/website-leads/1/qualification';
const loopback = request(localUrl, '127.0.0.1:3000', 'http://127.0.0.1:3000');
assert.equal(loopback.nextUrl.hostname, 'localhost', 'runtime reproduces NextURL loopback normalization');
accept('actual 127 Host passes despite normalized NextURL', loopback);
accept('localhost same origin', request('http://localhost:3000/api/example', 'localhost:3000', 'http://localhost:3000'));
accept('IPv6 actual Host same origin', request('http://[::1]:3000/api/example', '[::1]:3000', 'http://[::1]:3000'));
accept('HTTPS named Host same origin', request('https://crm.example.test/api/example', 'crm.example.test', 'https://crm.example.test'));
accept('uppercase HTTP Host uses canonical origin', request('https://crm.example.test/api/example', 'CRM.EXAMPLE.TEST', 'https://crm.example.test'));
accept('HTTP default port omitted', request('http://crm.example.test/api/example', 'crm.example.test', 'http://crm.example.test'));
accept('missing Origin retains existing authenticated nonbrowser contract', request(localUrl, '127.0.0.1:3000', null));
accept('missing Host uses canonical NextURL fallback', request('http://localhost:3000/api/example', null, 'http://localhost:3000'));

for (const [name, origin] of [
  ['different hostname', 'http://other.example.test:3000'],
  ['localhost is not identical to actual 127 Host', 'http://localhost:3000'],
  ['different port', 'http://127.0.0.1:20042'],
  ['omitted nondefault port', 'http://127.0.0.1'],
  ['different protocol', 'https://127.0.0.1:3000'],
  ['opaque Origin', 'null'],
  ['malformed Origin', 'not-a-url'],
  ['Origin with path', 'http://127.0.0.1:3000/path'],
  ['Origin with query', 'http://127.0.0.1:3000?query=1'],
  ['Origin with fragment', 'http://127.0.0.1:3000#fragment'],
  ['Origin with userinfo', 'http://user@127.0.0.1:3000'],
  ['Origin with trailing slash', 'http://127.0.0.1:3000/'],
  ['multiple serialized Origins', 'http://127.0.0.1:3000 https://other.example.test'],
]) reject(name, request(localUrl, '127.0.0.1:3000', origin));

for (const [name, host] of [
  ['Host with path', '127.0.0.1:3000/path'],
  ['Host with userinfo', 'user@127.0.0.1:3000'],
  ['Host with query', '127.0.0.1:3000?query=1'],
  ['Host with fragment', '127.0.0.1:3000#fragment'],
  ['Host with multiple values', '127.0.0.1:3000,other.example.test'],
  ['Host with invalid port', '127.0.0.1:not-a-port'],
  ['Host with out-of-range port', '127.0.0.1:65536'],
  ['Host with URL scheme', 'http://127.0.0.1:3000'],
  ['Host changed to another authority', 'other.example.test:3000'],
]) reject(name, request(localUrl, host, 'http://127.0.0.1:3000'));
reject('forwarded host cannot override actual Host', request(localUrl, '127.0.0.1:3000', 'https://other.example.test', {
  'x-forwarded-host': 'other.example.test', 'x-forwarded-proto': 'https',
}));

console.log(JSON.stringify({ passed: true, checks: checks.length, checkNames: checks,
  scope: 'synthetic NextRequest behavior only', businessWrites: 0, networkRequests: 0, modelCalls: 0 }));
