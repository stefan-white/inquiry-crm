import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inquiryDigest, reserveInquiryRequest, validateInquiryAuthorization } from "../../../src/lib/customer-mail/inquiry-authorization.ts";

const now = new Date("2026-12-05T00:00:00Z");
const scopeDigest = inquiryDigest({ model: "fixture", prompt: "v1", mode: "historical", account: "fixture" });
const candidateDigest = inquiryDigest(["synthetic-seal", "synthetic-input"]);
const grant = () => ({
  version: 1, id: "b".repeat(32), authorizationReference: "synthetic-review", approvedAt: now.toISOString(),
  expiresAt: new Date(+now + 48 * 3600000).toISOString(), scopeDigest, mode: "historical", candidateDigests: [candidateDigest],
  perRun: 2, dailyLimit: 2, totalRequests: 3, maxInputBytes: 1000, maxOutputTokens: 700, maxReservedTokens: 20000,
});
const request = { scopeDigest, mode: "historical", perRun: 2, dailyLimit: 2, now };
const call = { candidateDigest, inputBytes: 100, maxOutputTokens: 700, day: "2026-12-05", now };

test("AI authorization binds model, prompt, owner scope, mode, expiry and configured limits", () => {
  assert.equal(validateInquiryAuthorization(grant(), request).mode, "historical");
  for (const patch of [{ scopeDigest: inquiryDigest({ model: "other" }) }, { mode: "routine" },
    { perRun: 3 }, { perRun: NaN }, { dailyLimit: 3 }, { now: new Date(+now + 48 * 3600000) }])
    assert.throws(() => validateInquiryAuthorization(grant(), { ...request, ...patch }));
  assert.throws(() => validateInquiryAuthorization({ ...grant(), candidateDigests: [] }, request));
});

test("failed or repeated AI requests consume durable daily, batch and reserved-token budgets", () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "crm-model-budget-")));
  try {
    const authorization = validateInquiryAuthorization(grant(), request);
    reserveInquiryRequest(authorization, call, directory);
    reserveInquiryRequest(authorization, call, directory);
    assert.throws(() => reserveInquiryRequest(authorization, call, directory), /额度/);
    const nextDay = { ...call, day: "2026-12-06", now: new Date(+now + 86400000) };
    reserveInquiryRequest(authorization, nextDay, directory);
    assert.throws(() => reserveInquiryRequest(authorization, call, directory), /额度/);
    assert.throws(() => reserveInquiryRequest(authorization, nextDay, directory), /额度/);
    assert.throws(() => reserveInquiryRequest({ ...authorization, totalRequests: 4 }, nextDay, directory), /回执/);
    assert.throws(() => reserveInquiryRequest(authorization, { ...call, candidateDigest: inquiryDigest("other") }, directory), /输入/);
    assert.throws(() => reserveInquiryRequest(authorization, { ...call, inputBytes: 1001 }, directory), /输入/);
    assert.throws(() => reserveInquiryRequest(authorization, { ...call, maxOutputTokens: 701 }, directory), /输入/);
    const tokenGrant = { ...authorization, id: "c".repeat(32), maxReservedTokens: 4895 };
    assert.throws(() => reserveInquiryRequest(tokenGrant, call, directory), /额度/);
    assert.equal(fs.statSync(path.join(directory, authorization.id + ".sqlite")).mode & 0o077, 0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("a monthly routine grant preserves daily limits without truncating its aggregate token budget", () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "crm-monthly-budget-")));
  try {
    const days = 31, dailyLimit = 40, perRun = 5, inputBytes = 20000, maxOutputTokens = 700;
    const reservePerRequest = inputBytes + 4096 + maxOutputTokens;
    const monthly = validateInquiryAuthorization({
      ...grant(), mode: "routine", candidateDigests: [], dailyLimit, perRun,
      expiresAt: new Date(+now + days * 86400000).toISOString(),
      totalRequests: days * dailyLimit, maxInputBytes: inputBytes, maxOutputTokens,
      maxReservedTokens: days * dailyLimit * reservePerRequest,
    }, { ...request, mode: "routine", dailyLimit, perRun });
    for (let dayIndex = 0; dayIndex < days; dayIndex++) {
      const at = new Date(+now + dayIndex * 86400000);
      const current = { ...call, inputBytes, maxOutputTokens, day: at.toISOString().slice(0, 10), now: at };
      for (let attempt = 0; attempt < dailyLimit; attempt++) reserveInquiryRequest(monthly, current, directory);
      assert.throws(() => reserveInquiryRequest(monthly, current, directory), /额度/);
    }
    for (const maxReservedTokens of [0, Infinity, Number.MAX_SAFE_INTEGER + 1])
      assert.throws(() => validateInquiryAuthorization({ ...monthly, maxReservedTokens },
        { ...request, mode: "routine", dailyLimit, perRun }));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
