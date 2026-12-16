import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesAttachmentResendBody } from "../../../src/lib/customer-mail/forward-resend.ts";

const before = [
  "We have included the project background and can use the existing foundations after we verify the drawings for this particular building.",
  "Please review the material flow before the kickoff meeting and note where the customer needs equipment positioned for the technical team.",
];
const after = [
  "The customer needs to send the drawings with the machine envelope, site plan, utility locations, and working clearances before we issue a quotation.",
  "We can review the layout and staffing requirements with your engineers on Wednesday or agree on another date when the entire production group can attend.",
  "The proposed scope includes the transport system, welding jigs, and replacement tooling covered in the equipment list for this named plant.",
];
const oldFile = "Please find attached our project references.";
const newAccess = "The project reference file is too large to send, so please visit our website to view it.";
const original = [...before, oldFile, ...after].join("\n");
const resend = [...before, newAccess, ...after].join("\n");

test("links an attachment resend when the explicit size and access sentence is the only substantive change", () => {
  assert.equal(matchesAttachmentResendBody(original + "\nThanks & best regards!\nOld footer",
    resend + "\nThanks & best regards!\nNew footer"), true);
  assert.equal(matchesAttachmentResendBody(original, resend.replace("named plant", "another facility")), false);
  assert.equal(matchesAttachmentResendBody(original, resend.replace("too large to send", "available")), false);
  assert.equal(matchesAttachmentResendBody(original, resend.replace("visit our website", "send us a note")), false);
  assert.equal(matchesAttachmentResendBody(original, original), false);
  assert.equal(matchesAttachmentResendBody(oldFile + "\nFrom: sender@example.com\n" + original,
    newAccess + "\nFrom: sender@example.com\n" + resend), false);
  assert.equal(matchesAttachmentResendBody(original, resend + " ".repeat(12000)), false);
});
