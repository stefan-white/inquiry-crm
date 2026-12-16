import assert from "node:assert/strict";
import test from "node:test";
import { mailEvents } from "../../../src/lib/customer-mail/classify.ts";
import { readMailEvidence } from "../../../src/lib/customer-mail/original-evidence.ts";
import { formatMailTime, mailReturnPath, withInquiryReturn, withMailReturn } from "../../../src/lib/customer-mail/original-navigation.ts";
import { mailServerDate, originalDateHeader } from "../../../src/lib/imap/client.ts";
import { describeArchiveAttachments, describeFetchedAttachments, previewArchiveAttachments } from "../../../src/lib/imap/attachment-details.ts";
import { projectLocationFromOriginal } from "../../../src/lib/customers/project-location-evidence.ts";

test("project country recognizes an authored assembly location, including a wrapped quantity field", () => {
  const location = text => projectLocationFromOriginal({ text, html: null, attachments: null });
  assert.deepEqual(location("設備報價與產能！ 組裝地點：印尼 數\n量：10K/年"), {
    state: "located", country: "印度尼西亚", attachment: null,
  });
  assert.deepEqual(location("组装国家：印度尼西亞"), { state: "located", country: "印度尼西亚", attachment: null });
  assert.deepEqual(location("Assembly country: Indonesia"), { state: "located", country: "印度尼西亚", attachment: null });
  assert.deepEqual(location("組裝地點：印尼或馬來西亞"), { state: "review" });
  assert.deepEqual(location("組裝地點：印尼？"), { state: "review" });
  assert.deepEqual(location("組裝地點：印尼\n项目落地国家：越南"), { state: "review" });
  assert.deepEqual(location("Please revise the quotation.\n-----Original Message-----\n組裝地點：印尼"), { state: "unknown" });
  assert.deepEqual(location("公司地址：印度尼西亚"), { state: "unknown" });
});

const receivedAt = new Date("2026-12-09T16:02:03Z");
const mailbox = { id: 12n, userId: 8n, email: "operations@factory.example", archiveGeneration: 2 };
const request = { id: 720n, userId: mailbox.userId, accountId: mailbox.id, generation: 2, source: "event" };
const original = {
  id: 100n, messageId: "<first@buyer.example>", fromAddress: "buyer@buyer.example", toAddress: [], ccAddress: [],
  subject: "RFQ for welding line", textContent: "Please quote a welding line for our new factory.", receivedAt,
};
const [classified] = mailEvents(mailbox, {
  kind: "inbox", messageId: original.messageId, sender: original.fromAddress,
  subject: original.subject, occurredAt: receivedAt, text: original.textContent,
});
const event = { ...classified, archiveId: null };

function database({ binding = mailbox, rows = [], index = event, archive = null, archiveCandidates = [] } = {}) {
  return {
    mailAccount: { findFirst: async ({ where }) => {
      assert.deepEqual(where, { id: request.accountId, userId: request.userId, archiveGeneration: 2, deletedAt: null });
      return binding;
    } },
    inquiryMailEvent: { findFirst: async ({ where }) => {
      assert.deepEqual(where, { id: request.id, accountId: request.accountId, userId: request.userId, generation: 2 });
      return index;
    } },
    mailFolderMessage: {
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { id: 17n, userId: request.userId, accountId: request.accountId, version: 2, occurredAt: receivedAt });
        return archive;
      },
      findMany: async ({ where, take }) => {
        assert.deepEqual(where, { userId: request.userId, accountId: request.accountId, version: 2,
          occurredAt: receivedAt, kind: { in: ["inbox", "sent", "archive", "custom"] } });
        assert.equal(take, 51);
        return archiveCandidates;
      },
    },
    $queryRaw: async (query, ...parameters) => {
      assert.deepEqual(parameters.slice(0, 3), [request.accountId, request.userId, request.generation]);
      assert.match(parameters[3].sql, /a\.connection_version=b\.archive_generation/);
      assert.match(parameters[3].sql, /m\.source_archive_generation=b\.archive_generation/);
      return rows;
    },
  };
}

test("an index with a physical archive link renders the archived original", async () => {
  const attachments = describeArchiveAttachments({ type: "multipart/mixed", childNodes: [
    { type: "text/plain", part: "1" },
    { type: "application/pdf", part: "2", disposition: "attachment", dispositionParameters: { filename: "spec.pdf" } },
  ] });
  const result = await readMailEvidence(database({
    index: { ...event, archiveId: 17n },
    archive: { subject: "Archived message", occurredAt: receivedAt, text: "", html: "<p>Original body</p>",
      attachmentCount: attachments.count, attachmentDetails: attachments.details },
  }), request);
  assert.equal(result.kind, "archive");
  assert.equal(result.body, "Original body");
  assert.equal(result.reason, event.reason);
  assert.equal(result.attachmentCount, 1);
  assert.deepEqual(result.attachmentDetails, [{ name: "spec.pdf", mime: "application/pdf", status: "not_fetched" }]);
});

test("attachment inspection bounds text and distinguishes oversized, invalid and unsupported bytes", () => {
  const [parsed, large, invalid, unsupported] = describeFetchedAttachments([
    { contentType: "text/csv", filename: "sizes.csv", content: Buffer.from("A".repeat(4000)) },
    { contentType: "text/plain", content: Buffer.alloc(65537) },
    { contentType: "text/plain", content: Buffer.from([255]) },
    { contentType: "application/octet-stream", filename: "drawing.dwg", content: Buffer.from("data") },
  ]);
  assert.equal(parsed.status, "preview");
  assert.equal(parsed.preview.length, 3000);
  assert.equal(large.status, "size_limit");
  assert.equal(invalid.status, "decode_failed");
  assert.equal(unsupported.status, "unsupported");
  const archive = describeArchiveAttachments({
    type: "multipart/mixed",
    childNodes: Array.from({ length: 23 }, (_, index) => ({ type: "application/pdf", disposition: "attachment", part: String(index + 1) })),
  });
  assert.equal(archive.count, 23);
  assert.equal(archive.details.length, 20);
});

test("archived UTF-8 text is bounded, uses exact MIME part bytes and retains independent format and fetch outcomes", async () => {
  const text = Buffer.from("项目落地国家：越南");
  const base64 = Buffer.from(text.toString("base64"));
  const quoted = Buffer.from("part=2Ccount=\r\n\nframe=2C5");
  const attachment = (part, name, extras = {}) => ({
    part, type: "text/plain", disposition: "attachment", dispositionParameters: { filename: name }, ...extras,
  });
  const manifest = describeArchiveAttachments({ type: "multipart/mixed", childNodes: [
    attachment("2", "location.txt", { encoding: "base64", size: base64.length }),
    attachment("3", "scope.csv", { type: "text/csv", encoding: "quoted-printable", size: quoted.length }),
    attachment("4", "corrupt.txt", { encoding: "base64", size: 4 }),
    attachment("5", "incomplete.txt", { size: 10 }),
    attachment("6", "deferred.txt"),
    attachment("7", "too-large.txt", { size: 65537 }),
    attachment("8", "spec.pdf", { type: "application/pdf" }),
    attachment("9", "legacy-charset.txt", { parameters: { charset: "windows-1252" } }),
  ] });
  const previews = await previewArchiveAttachments(manifest, async requests => {
    assert.deepEqual(requests, [
      { key: "2", maxLength: base64.length + 3 }, { key: "3", maxLength: quoted.length + 3 },
      { key: "4", maxLength: 7 }, { key: "5", maxLength: 13 },
    ]);
    return new Map([["2", base64], ["3", quoted], ["4", Buffer.from("???=")], ["5", Buffer.from("short")]]);
  });
  assert.deepEqual(previews.map(detail => detail.status), [
    "preview", "preview", "decode_failed", "fetch_failed", "not_fetched", "size_limit", "not_fetched", "unsupported",
  ]);
  assert.equal(previews[1].preview, "part,count\nframe,5");
  assert.deepEqual(projectLocationFromOriginal({ text: null, html: null, attachments: previews }),
    { state: "located", country: "越南", attachment: 1 });
  const disconnected = await previewArchiveAttachments(manifest, async () => { throw Error("Fixture disconnected"); });
  assert.equal(disconnected[0].status, "fetch_failed");
  assert.equal(disconnected[7].status, "unsupported");
});

test("only a unique current original with the same fingerprint supplies missing archive evidence", async () => {
  const unrelated = { ...original, messageId: "<second@buyer.example>", textContent: "Different body" };
  assert.equal((await readMailEvidence(database({ rows: [unrelated, original] }), request)).body, original.textContent);
  for (const rows of [[unrelated], [original, original]]) {
    const result = await readMailEvidence(database({ rows }), request);
    assert.equal(result.kind, "index");
    assert.equal(result.body, null);
    assert.equal(result.reason, event.reason);
  }
});

test("missing mailbox binding gives no evidence even when the index exists", async () => {
  assert.equal(await readMailEvidence(database({ binding: null, rows: [original] }), request), null);
});

test("an unlinked archive restores only the exact same historical mail event", async () => {
  const archived = { kind: "inbox", sender: original.fromAddress, subject: original.subject,
    text: original.textContent, occurredAt: receivedAt, messageId: original.messageId };
  const similar = { ...archived, messageId: "<unrelated@buyer.example>" };
  const result = await readMailEvidence(database({ archiveCandidates: [similar, archived] }), request);
  assert.equal(result.kind, "archive");
  assert.equal(result.body, original.textContent);
  const ambiguous = await readMailEvidence(database({ archiveCandidates: [archived, archived] }), request);
  assert.equal(ambiguous.kind, "index");
});

test("mail returns preserve parameters and reject routes outside the dashboard", () => {
  const returnTo = "/dashboard?date=2026-12-10&year=2026&page=2#inquiry-briefing";
  const href = withMailReturn("/dashboard/mail/archive?id=17", returnTo);
  const params = new URLSearchParams(href.split("?")[1]);
  assert.equal(params.get("id"), "17");
  assert.equal(mailReturnPath(params.get("returnTo")), returnTo);
  for (const target of ["//external.example", "/dashboard/../login", "/dashboard\\@other.example", "/dashboarding", "/dashboard\n/foo"]) {
    assert.equal(mailReturnPath(target), null);
  }
  assert.equal(withMailReturn("/dashboard/leads?websiteLeadId=6", returnTo), "/dashboard/leads?websiteLeadId=6");
  assert.equal(formatMailTime(receivedAt), "2026/12/10 00:02:03");
});

test("first contact preserves the inquiry context through an original mail round trip", () => {
  const diary = "/dashboard?view=inquiries&date=2026-12-10&year=2026&page=2#inquiry-briefing";
  const task = "/dashboard/followups/first-contact?task=17";
  const fromDiary = withInquiryReturn(task, diary);
  const at = (href) => new URL(href, "https://crm.invalid").searchParams;
  assert.equal(at(fromDiary).get("task"), "17");
  assert.equal(at(fromDiary).get("returnTo"), diary);
  assert.equal(at(withMailReturn("/dashboard/mail/archive?id=31", fromDiary)).get("returnTo"), fromDiary);
  assert.equal(withInquiryReturn(task, "//external.example"), task);
});

test("mail server timestamp stays distinct from the raw message Date offset", () => {
  assert.equal(mailServerDate(receivedAt), receivedAt);
  assert.equal(mailServerDate(new Date("invalid")), null);
  assert.equal(mailServerDate(undefined), null);
  assert.equal(originalDateHeader(Buffer.from("Date: Wed, 9 Dec 2026\r\n 08:30:00 -0700\r\nSubject: Proposal")),
    "Wed, 9 Dec 2026 08:30:00 -0700");
  assert.equal(originalDateHeader("Resent-Date: Wed, 9 Dec 2026 08:30:00 -0700"), null);
});
