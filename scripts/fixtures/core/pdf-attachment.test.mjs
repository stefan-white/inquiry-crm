import assert from "node:assert/strict";
import test from "node:test";
import { readAttachmentPdfInCandidateSandbox } from "../../attachment-pdf-preview.mjs";
import { describeArchiveAttachments, previewArchiveAttachments } from "../../../src/lib/imap/attachment-details.ts";
import { attachmentPdf } from "./pdf-attachment-fixture.mjs";

test("the bounded PDF subprocess reads selectable text and reports textless and malformed files", async () => {
  assert.deepEqual(await readAttachmentPdfInCandidateSandbox(attachmentPdf()),
    { status: "preview", preview: "Project drawing revision 2" });
  assert.deepEqual(await readAttachmentPdfInCandidateSandbox(attachmentPdf("20 20 100 100 re S")), { status: "no_text" });
  assert.deepEqual(await readAttachmentPdfInCandidateSandbox(Buffer.from("%PDF-1.4\ninvalid")), { status: "decode_failed" });
});

test("archive PDF previews fetch one bounded part and keep larger and CAD originals out of extraction", async () => {
  const bytes = attachmentPdf();
  const attachment = (part, filename, type, size) => ({
    part, type, size, disposition: "attachment", dispositionParameters: { filename },
  });
  const manifest = describeArchiveAttachments({ type: "multipart/mixed", childNodes: [
    attachment("2", "Tiny PDF.pdf", "application/octet-stream", bytes.length),
    attachment("3", "Another PDF.pdf", "application/pdf", bytes.length),
    attachment("4", "Large PDF.pdf", "application/pdf", 2 * 1024 * 1024 + 1),
    attachment("5", "CAD drawing.dwg", "application/octet-stream", 1024),
  ] });
  const extracted = await previewArchiveAttachments(manifest, async parts => {
    assert.deepEqual(parts, [{ key: "2", maxLength: bytes.length + 3 }]);
    return new Map([["2", Buffer.concat([bytes, Buffer.from("\r\n")])]]);
  }, readAttachmentPdfInCandidateSandbox);
  assert.deepEqual(extracted.map(part => part.status), ["preview", "not_fetched", "size_limit", "not_fetched"]);
  assert.equal(extracted[0].preview, "Project drawing revision 2");
  const otherSuffix = await previewArchiveAttachments(manifest,
    async () => new Map([["2", Buffer.concat([bytes, Buffer.from("xx")])]]), readAttachmentPdfInCandidateSandbox);
  assert.equal(otherSuffix[0].status, "fetch_failed");
});
