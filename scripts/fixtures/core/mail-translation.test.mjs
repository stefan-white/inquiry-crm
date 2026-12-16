import assert from "node:assert/strict";
import test from "node:test";
import { modelFor } from "../../../src/lib/ai-model.ts";
import { translationParts, translationRequest } from "../../../src/lib/customer-mail/translation.ts";
import { readMailEvidence } from "../../../src/lib/customer-mail/original-evidence.ts";

test("mail translation accepts only a bounded reference, never arbitrary prompt text", () => {
  const ref = { source: "inbox", id: "123", account: "24", generation: 1, part: 0 };
  assert.equal(translationRequest.parse(ref).id, BigInt(123));
  for (const invalid of [{ source: "draft" }, { id: "18446744073709551616" }, { id: "0" }, { part: -1 },
    { account: 2 }, { generation: 4294967296 }, { body: "arbitrary" }, { userId: "1" }]) {
    assert.equal(translationRequest.safeParse({ ...ref, ...invalid }).success, false);
  }
  assert.equal(modelFor.mail_translation, "gpt-6.3-astra");
});

test("translation keeps paragraphs and technical details and masks before splitting", () => {
  const text = "AA6061, VDI 3643\r\n\r\nPlease quote 65 m.\n" + "x".repeat(4950) +
    " buyer@example.org\nhttps://example.org/secret\npassword: private\n+1 234 555 6789\n" + "😀".repeat(3000) + "END";
  const parts = translationParts(text);
  assert.ok(parts.length >= 3 && parts.every(part => part.length <= 5000 && part.isWellFormed()));
  assert.match(parts[0], /^AA6061, VDI 3643\n\nPlease quote 65 m\./);
  assert.doesNotMatch(parts.join(""), /example|private|6789|buyer|secret/);
  assert.ok(parts.at(-1).endsWith("END"));
  assert.deepEqual(translationParts(" \n "), []);
});

test("archive translation checks owner, active account and current generation before resolving HTML", async () => {
  const request = { source: "archive", id: 31n, accountId: 2n, userId: 4n, generation: 7 };
  const tx = {
    mailAccount: { findFirst: async ({ where }) => {
      assert.deepEqual(where, { id: 2n, userId: 4n, archiveGeneration: 7, deletedAt: null });
      return null;
    } },
    mailFolderMessage: { findFirst: async ({ where }) => {
      assert.deepEqual(where, { id: 31n, accountId: 2n, userId: 4n, version: 7 });
      return { text: "", html: "<p>65 m</p><img src='https://example.org/tracker'>" };
    } },
  };
  assert.equal(await readMailEvidence(tx, request), null);
  tx.mailAccount.findFirst = async () => ({ id: 2n });
  assert.equal((await readMailEvidence(tx, request)).body, "65 m");
});

import { readTranslationDeltas } from "../../../src/lib/customer-mail/translation.ts";
import { readTranslationPart } from "../../../src/lib/customer-mail/translation-reader.ts";

test("stream accepts only the configured model and requires a completed response", async () => {
  const model = modelFor.mail_translation;
  const line = (content, reason = null, name = model) => "data: " +
    JSON.stringify({ model: name, choices: [{ delta: { content }, finish_reason: reason }] });
  const read = lines => Array.fromAsync(readTranslationDeltas(lines, model));
  const ok = [line("主题\n"), "", line("正文"), line("", "stop"), "data: [DONE]"];
  assert.deepEqual(await read(ok), ["主题\n", "正文"]);
  await assert.rejects(read(ok.slice(0, -1)));
  await assert.rejects(read([line("partial"), "data: [DONE]"]));
  await assert.rejects(read([line("partial", "length"), "data: [DONE]"]));
  await assert.rejects(read([line("wrong", "stop", "other"), "data: [DONE]"]));
});

test("display complete UTF-8 prefixes before the last record and reject partial results", async () => {
  const bytes = new TextEncoder().encode('{"delta":"第一段"}\n{"delta":"第二段"}\n{"done":true}\n');
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  const first = Promise.withResolvers();
  const result = readTranslationPart(new Response(body), first.resolve);
  controller.enqueue(bytes.slice(0, 12));
  controller.enqueue(bytes.slice(12, 26));
  assert.equal(await first.promise, "第一段");
  controller.enqueue(bytes.slice(26));
  controller.close();
  assert.equal(await result, "第一段第二段");
  for (const end of ["", '{"error":true}\n', '{"done":tr']) {
    await assert.rejects(readTranslationPart(new Response('{"delta":"片段"}\n' + end), () => {}));
  }
});
