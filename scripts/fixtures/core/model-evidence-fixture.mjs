import { execFileSync } from "node:child_process";
import "../../briefing-runtime.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { mock } from "node:test";
import { generateMorningReport } from "../../../src/lib/customer-mail/morning-report.ts";
import { reviewItem } from "../../../src/lib/customer-mail/deep-review.ts";

async function verifyEvidence({ db, owner, pub, archive, mail }, variant) {
  const at = new Date(Date.UTC(2022, 7, 15 + variant));
  const peer = "review-" + variant + "@fixture.invalid";
  const contact = ["buyer", "purchasing", "workshop"][variant] + "@fixture.invalid";
  const phone = ["138 5555 2200", "139 5555 3300", "137 5555 4400"][variant];
  const linkKey = "synthetic-link-" + variant, inlineKey = "synthetic-inline-" + variant;
  const privateText = contact + " +86 " + phone + " https://example.invalid/file?ref=" + linkKey + " token=" + inlineKey;
  const subject = "Valve specification " + contact;
  const removed = await db.mailAccount.create({ data: { userId: owner.id, email: "removed@fixture.invalid",
    imapHost: "192.0.2.5", password: "unused", deletedAt: at } });
  const add = (box, id, text) => {
    const sender = variant === 0 ? peer : "synthetic@workshop.invalid";
    const recipient = variant === 1 ? peer : box.email;
    const body = variant === 2 ? text + " Reference " + peer : text;
    return archive(box, { ...mail(id, sender, box, body, subject), receivedAt: at }, "inbox", recipient);
  };
  const active = await add(pub, 9951, "CURRENT-ORIGINAL " + privateText);
  const stale = await add({ ...pub, archiveGeneration: pub.archiveGeneration + 1 }, 9952, "WRONG-GENERATION");
  const unbound = await add(removed, 9953, "REMOVED-MAILBOX");
  const event = await db.inquiryMailEvent.create({ data: { userId: owner.id, accountId: pub.id,
    generation: pub.archiveGeneration, fingerprint: "a".repeat(64), peer, subject,
    type: "ask", reason: "Fixture question", occurredAt: at, archiveId: active.id } });
  const item = { id: "fixture/model-evidence", peer, title: "Fixture organization " + privateText,
    need: "Test specification", when: at.toISOString().slice(0, 10), href: "/dashboard/followups" };
  const inputs = [];
  const judgment = { judgment: "Fixture", refs: [1] };
  const answer = { industry: judgment, identity: judgment, handoff: judgment, next: "Verify", suggestedAction: "verify" };
  // Capture the serialized request body at the transport boundary, including the web-search request.
  const transport = mock.method(https, "request", (url, _options, onResponse) => {
    const req = new EventEmitter();
    req.end = raw => {
      const payload = JSON.parse(raw);
      assert.equal(payload.model, "gpt-6.3-astra");
      const morning = url.endsWith("/chat/completions");
      assert.ok(morning || url.endsWith("/responses"));
      inputs.push(JSON.parse(morning ? payload.messages.at(-1).content : payload.input));
      const result = morning ? { model: payload.model, choices: [{ finish_reason: "stop", message: { content: '{"points":[]}' } }] }
        : { status: "completed", model: payload.model, output: [{ type: "message", content: [{ type: "output_text",
          text: payload.tools ? "Official source " + privateText : JSON.stringify(answer),
          ...(payload.tools && { annotations: [{ type: "url_citation", title: "Fixture source",
            url: "https://example.invalid/public?token=fake-citation-key" }] }) }] }] };
      const res = Readable.from([JSON.stringify(result)]);
      res.statusCode = 200;
      onResponse(res);
    };
    return req;
  });
  syncBuiltinESMExports();
  const env = { CRM_MORNING_USER_ID: String(owner.id), MAIL_AI_PROVIDER: "openai", MAIL_AI_API_KEY: "synthetic",
    MAIL_AI_MODEL: "fixture", MAIL_AI_BASE_URL: "https://api.openai.com/v1" };
  const original = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  try {
    Object.assign(process.env, env);
    if (variant === 0) execFileSync(process.execPath, ["--import","tsx","scripts/fixtures/core/briefing-worker-probe.mjs",
      new Date(+at + 80 * 60_000).toISOString()], { cwd:new URL("../../../",import.meta.url), stdio:"inherit", timeout:60000 });
    assert.equal(await generateMorningReport(new Date(+at + 3_600_000)), "generated");
    assert.equal(await generateMorningReport(new Date(+at + 3_600_000)), "saved");
    const report = await reviewItem(item, owner.id);
    assert.equal(report.model, "gpt-6.3-astra");
    assert.deepEqual(await reviewItem(item, owner.id), report);
    assert.equal(inputs.length, 3);
    assert.match(JSON.stringify(inputs[0].evidence), /CURRENT-ORIGINAL/);
    assert.match(JSON.stringify(inputs[2].证据), /CURRENT-ORIGINAL/);
    const wire = JSON.stringify(inputs);
    for (const marker of ["WRONG-GENERATION", "REMOVED-MAILBOX", contact, phone, linkKey, inlineKey, "fake-citation-key"]) assert.ok(!wire.includes(marker), marker);
    const links = report.sources.map(s => s.href);
    assert.ok(links.includes("/dashboard/mail/archive?id=" + active.id));
    for (const row of [stale, unbound]) assert.ok(!links.includes("/dashboard/mail/archive?id=" + row.id));
  } finally {
    transport.mock.restore();
    syncBuiltinESMExports();
    for (const [k, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    await db.inquiryMailEvent.delete({ where: { id: event.id } });
    await db.mailFolderMessage.deleteMany({ where: { id: { in: [active.id, stale.id, unbound.id] } } });
    await db.mailAccount.delete({ where: { id: removed.id } });
  }
}

export async function modelEvidenceFixture(fixture) {
  for (const variant of [0, 1, 2]) await verifyEvidence(fixture, variant);
  fixture.passed("morning and deep review redact generated contact fields and restrict sender, recipient and body matches to current bindings");
}
