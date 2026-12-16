import assert from "node:assert/strict";
import test from "node:test";
import { customerDeliveryFeedback, matchesDeliveryFeedback } from "../../../src/lib/customer-mail/matter-deliveries.ts";

const mailbox = "sales@fixture.invalid";
const recipients = { to: [{ address: mailbox }], cc: [], bccCount: 0 };
const classify = (text, envelope = recipients) => customerDeliveryFeedback({ text, recipients: envelope }, mailbox);

test("explicit buyer receipts identify the file kind and the stated revision", () => {
  for (const [body, document] of [
    ["Received the quotation.", "报价"],
    ["Thanks, we received the drawings.", "图纸"],
    ["Got the revised proposal.", "方案"],
    ["已收到报价。", "报价"],
    ["图纸已收到。", "图纸"],
  ]) {
    assert.deepEqual(classify(body), { kind: "receipt", document, revision: null });
  }
  const revision = classify("We have received the drawings Rev. 2.");
  assert.deepEqual(revision, { kind: "receipt", document: "图纸", revision: "2" });
  assert.ok(matchesDeliveryFeedback({ name: "Press Drawing Rev 2.pdf", kind: "图纸" }, revision));
  assert.equal(matchesDeliveryFeedback({ name: "Press Drawing Rev 1.pdf", kind: "图纸" }, revision), false);
  assert.equal(matchesDeliveryFeedback({ name: "Press Drawing.pdf", kind: "图纸" }, revision), false);
});

test("resend requests and file-access problems never become receipt evidence", () => {
  for (const body of [
    "We haven't received the drawings. Please resend.",
    "We received the drawings but can't open them.",
    "Please resend the drawings.",
    "尚未收到图纸。",
    "已收到图纸，但无法打开。",
  ]) {
    assert.deepEqual(classify(body), { kind: "resend", document: "图纸", revision: null });
  }
});

test("acknowledgments without a clear document and direct recipient remain unconfirmed", () => {
  for (const body of [
    "Received, thanks.",
    "We received the email about the drawings.",
    "已收到有关图纸的邮件。",
    "Have you received the drawings?",
    "When we have received the drawings, we will review.",
    "Please send the drawings.",
    "We received the drawings and the quotation.",
    "We received the drawings Rev 1 or Rev 2.",
    "We haven't received the invoice. We received the drawings.",
    "Thank you.\n\n-----Original Message-----\nWe received the drawings.",
  ]) {
    assert.equal(classify(body), null, body);
  }
  assert.equal(classify("We received the drawings.", { ...recipients, to: [{ address: "other@fixture.invalid" }] }), null);
  assert.equal(classify("We received the drawings.", { ...recipients, bccCount: 1 }), null);
});
