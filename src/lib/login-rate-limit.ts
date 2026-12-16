import { isIP } from "node:net";
type AttemptRecord = {
  count: number;
  firstFailureAt: number;
  blockedUntil: number;
};

declare global {
  var __loginRateLimitStore__: Map<string, AttemptRecord> | undefined;
}

const store = globalThis.__loginRateLimitStore__ ?? new Map<string, AttemptRecord>();
globalThis.__loginRateLimitStore__ = store;

const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 5;
const BLOCK_DURATION_MS = 15 * 60 * 1000;

// Nginx must overwrite X-Real-IP; its appended X-Forwarded-For contains client input.
function getKey(scope: string, request: Request) {
  const now = Date.now();
  if (now >= nextSweep) {
    nextSweep = now + 60_000;
    for (const [key, r] of store) {
      if (now >= Math.max(r.firstFailureAt + FAILURE_WINDOW_MS, r.blockedUntil)) store.delete(key);
    }
  }
  const value = request.headers.get("x-real-ip")?.trim() || "";
  const key = scope + ":" + (isIP(value) ? value : "unknown");
  return store.has(key) || store.size < 10000 ? key : scope + ":overflow";
}
let nextSweep = 0;

function createBlockedResponse(blockedUntil: number) {
  const retryAfter = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));

  return Response.json(
    {
      code: 429,
      message: "登录失败次数过多，请 15 分钟后再试",
      data: null,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
      },
    }
  );
}

export function checkLoginRateLimit(scope: string, request: Request) {
  const key = getKey(scope, request);
  const now = Date.now();
  const record = store.get(key);

  if (!record) {
    return null;
  }

  if (record.blockedUntil > now) {
    return createBlockedResponse(record.blockedUntil);
  }

  if (now - record.firstFailureAt > FAILURE_WINDOW_MS) {
    store.delete(key);
  }

  return null;
}

export function recordLoginFailure(
  scope: string,
  request: Request
) {
  const key = getKey(scope, request);
  const now = Date.now();
  const current = store.get(key);

  if (!current || now - current.firstFailureAt > FAILURE_WINDOW_MS) {
    store.set(key, {
      count: 1,
      firstFailureAt: now,
      blockedUntil: 0,
    });
  } else {
    current.count += 1;
    if (current.count >= MAX_FAILURES) {
      current.blockedUntil = now + BLOCK_DURATION_MS;
    }
    store.set(key, current);
  }

  const updated = store.get(key);
  if (updated?.blockedUntil && updated.blockedUntil > now) {
    return createBlockedResponse(updated.blockedUntil);
  }

  return null;
}

export function clearLoginFailures(scope: string, request: Request) {
  const key = getKey(scope, request);
  if (!key.endsWith(":overflow")) store.delete(key);
}
