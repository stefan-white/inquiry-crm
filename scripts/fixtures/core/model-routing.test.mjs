import assert from "node:assert/strict";
import { test } from "node:test";
import { modelConfig, modelFor } from "../../../src/lib/ai-model.ts";
import { deferTriage } from "../../../src/lib/customer-mail/inquiry-usage.ts";

test("route by business task even with stale environment", () => {
  const original = process.env;
  try {
    process.env = {...original, MAIL_AI_PROVIDER:"openai",MAIL_AI_MODEL:"retired",MAIL_AI_API_KEY:"mock",MAIL_AI_BASE_URL:"https://api.openai.com/v1"};
    assert.equal(modelConfig().model,"gpt-6.2-sol");
    assert.equal(modelConfig("website_inquiry_assessment").model,"gpt-6.2-sol");
    assert.equal(modelConfig("daily_brief").model,"gpt-6.3-astra");
    assert.equal(modelFor.deep_review,"gpt-6.3-astra");
  } finally { process.env = original; }
});

test("network failures pause batches and cap retries at hourly intervals", () => {
  const usage = {};
  deferTriage(usage, "response", 0);
  assert.equal(usage.retryAfter, undefined);
  for (const minutes of [5,10,20,40,60,60]) {
    deferTriage(usage, "network", 100);
    assert.equal(usage.retryAfter, 100 + minutes * 60000);
  }
});
