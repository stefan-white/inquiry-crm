import assert from "node:assert/strict";
import test from "node:test";
import { reviewAssignment } from "../../../src/lib/customer-mail/mail-review.ts";
import { mailCacheKey, mailResultCache } from "../../../src/lib/customer-mail/mail-ai-cache.ts";
import { translateSections, parallelSections } from "../../../src/lib/customer-mail/translation.ts";

const sellers = [{ id: 1n, name: "A", email: "a@example.test" }, { id: 2n, name: "B", email: "b@example.test" }];
const proof = "This is for a plant in Turkey";
const assessment = { priority: "优先跟进", siteCountry: "Turkey", siteQuote: proof };
const input = { sellers, buyers: [], tasks: [], direct: true, body: proof, subject: "RFQ",
  assessment, territories: new Map([["TR", new Set(["b@example.test"])]]) };

test("review checks primary owner and current handoff before recommending a territory", () => {
  assert.equal(reviewAssignment(input).name, "B");
  const buyers = [{ id: 4n, owner: 1n, visibility: "private" }];
  assert.equal(reviewAssignment({ ...input, buyers }).name, "A");
  assert.equal(reviewAssignment({ ...input, buyers, tasks: [{ assigneeId: 2n }] }).name, "B");
  for (const change of [{ buyers: [...buyers,...buyers] }, { buyers, sellers: [sellers[1]] },
    { tasks: [{ pendingTransfer: true }] }, { tasks: [{ assigneeId: 10n }] }, { direct: false },
    { body: "Company based in Turkey" }, { body: "Thanks\nFrom: buyer\n" + proof },
    { body: "Project country: Spain\n" + proof }, { subject: "Re: Quote" }, { sellers: [] }])
    assert.equal(reviewAssignment({ ...input, ...change }).name, "运营核实");
  assert.equal(reviewAssignment({ ...input, assessment: { priority: "非采购" } }).name, "无需分配");
});

test("cache isolates user, message generation and exact content, including expiry", () => {
  const cache = mailResultCache(2, 0);
  const key = mailCacheKey("1", ["4", 1], "original");
  cache.set(key, "ok");
  assert.equal(cache.get(key), undefined);
  assert.notEqual(key, mailCacheKey("2", ["4", 1], "original"));
  assert.notEqual(key, mailCacheKey("1", ["4", 2], "original"));
  assert.notEqual(key, mailCacheKey("1", ["4", 1], "changed"));
});

test("parallel translation streams first section in order even if the second finishes early", async () => {
  const text = "a".repeat(1450) + "\n\n" + "b".repeat(1450);
  const sections = parallelSections(text);
  assert.deepEqual(sections, ["a".repeat(1450), "b".repeat(1450)]);
  assert.equal(parallelSections("x".repeat(3500)).length, 1);
  const second = Promise.withResolvers();
  async function* translate(title) {
    if (title) { yield "主题\n"; await second.promise; yield "第一段"; }
    else { yield "第二段"; second.resolve(); }
  }
  let displayed = "";
  const result = await translateSections("subject", sections, new AbortController().signal, d => displayed += d, translate);
  assert.equal(displayed, "主题\n第一段\n\n第二段");
  assert.equal(result, displayed);
});
