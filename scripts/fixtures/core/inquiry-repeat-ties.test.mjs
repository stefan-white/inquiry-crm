import assert from "node:assert/strict";
import test from "node:test";
import { collapseAiRepeats, repeatWindow, requestFingerprint } from "../../../src/lib/customer-mail/inquiry-repeats.ts";
import { isForwardOriginal, isReplySubject, retainForwardOriginal, matchOperatorForwards } from "../../../src/lib/customer-mail/operator-forwards.ts";

test("a quoted forward inside a sent reply is not another handoff", () => {
  const mail = { text: "Begin forwarded message\nFrom: buyer@example.invalid", html: "" };
  for (const subject of ["Re: Fw: RFQ", " 回复：转发：询价", "AW: Fwd: RFQ", "SV: FW: RFQ", "Ynt: Fw: RFQ", "答复：RFQ"]) {
    assert.equal(isReplySubject(subject), true);
    assert.equal(isForwardOriginal({ ...mail, subject }), false);
  }
  for (const subject of ["Fw: Re: RFQ", "转发：回复：询价", "RFQ"]) {
    assert.equal(isReplySubject(subject), false);
    assert.equal(isForwardOriginal({ ...mail, subject }), true);
  }
});

const wording = "Please quote forty welding fixtures for our new vehicle assembly line, including installation and the delivery schedule.";
const quote = wording.toLowerCase().replace(/\s+/g, "");
const base = { peer: "buyer@example.invalid", at: "2026-12-01T00:00:00.000Z", kind: "邮件询盘",
  decidedBy: "ai", need: wording, requestFingerprint: requestFingerprint(wording), originalSubject: "RFQ-42" };
const record = (key, extra = {}) => {
  const item = { ...base, key, originalMessageId: `<${key}@example.invalid>`, ...extra };
  item.forwardOriginals = [{ peer: item.peer, at: item.at, kind: item.kind,
    originalMessageId: item.originalMessageId, originalSubject: item.originalSubject, quote }];
  return item;
};
const permutations = items => items.length ? items.flatMap((item, index) =>
  permutations(items.filter((_, position) => index !== position)).map(rest => [item, ...rest])) : [[]];

test("all tie permutations keep the same original and every envelope still proves a handoff", () => {
  for (const order of permutations(["z", "m", "a"])) {
    const input = order.map(key => record(key));
    const before = [...input];
    const callbacks = [];
    const result = collapseAiRepeats(input, (kept, repeated) => {
      callbacks.push([kept, repeated]);
      retainForwardOriginal(kept, repeated);
    });
    assert.deepEqual(input, before);
    assert.equal(result.length, 1);
    assert.equal(result[0], input.find(item => item.key === "a"));
    assert.equal(callbacks.length, 2);
    assert.ok(callbacks.every(([kept, repeated]) => kept === result[0] && repeated !== kept));
    assert.deepEqual(result[0].forwardOriginals.map(item => item.originalMessageId).sort(),
      ["<a@example.invalid>", "<m@example.invalid>", "<z@example.invalid>"]);
    const sent = ["z", "m"].map((key, index) => ({ id: String(index + 1), sender: "info@staff.example.invalid",
      subject: "Fwd: RFQ-42", text: wording, html: "",
      recipients: { to: [{ address: "repone@staff.example.invalid" }], inReplyTo: `<${key}@example.invalid>` },
      occurredAt: new Date("2026-12-01T01:00:00.000Z") }));
    const matched = matchOperatorForwards(result, sent, new Set(["repone@staff.example.invalid"]));
    assert.equal(matched.matches.get("a")?.length, 2);
  }
});

test("an identified original wins mixed missing-key ties without requiring a key on every generic input", () => {
  for (const missing of [undefined, 7, { source: "legacy" }]) {
    const unknown = record(missing), identified = record("a");
    for (const input of [[unknown, identified], [identified, unknown]]) {
      const result = collapseAiRepeats(input);
      assert.equal(result.length, 1);
      assert.equal(result[0], identified);
    }
  }
});

test("tie selection preserves the date window, distinct projects and manual or forwarded rows", () => {
  for (const delta of [1, repeatWindow - 1, repeatWindow, repeatWindow + 1]) {
    const first = record("z"), later = record("a", { at: new Date(Date.parse(base.at) + delta).toISOString() });
    const result = collapseAiRepeats([later, first]);
    assert.equal(result[0], first);
    assert.equal(result.length, delta < repeatWindow ? 1 : 2);
  }
  for (const extra of [{ originalSubject: "RFQ-43" }, { peer: "another@example.invalid" },
    { decidedBy: "manual" }, { kind: "转发线索" }]) {
    const first = record("z", extra), second = record("a", extra);
    const result = collapseAiRepeats([first, second]);
    const differentIdentity = extra.originalSubject || extra.peer;
    if (differentIdentity) {
      assert.equal(collapseAiRepeats([record("z"), second]).length, 2);
    } else {
      assert.equal(result.length, 2);
    }
  }
  const manual = record("z", { decidedBy: "manual" }), ai = record("a");
  assert.deepEqual(collapseAiRepeats([manual, ai]), [manual]);
  assert.deepEqual(collapseAiRepeats([ai, manual]), [ai, manual]);
});
