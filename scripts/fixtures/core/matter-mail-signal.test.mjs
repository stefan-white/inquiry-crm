import assert from "node:assert/strict";
import { test } from "node:test";
import { buyerRequests } from "../../../src/lib/customer-mail/matter-mail-signal.ts";

const meeting = "Kindly suggest three meeting times for the demo.";
const nda = "Could you execute and send back our demo NDA?";
const references = "Would you send examples of similar lab projects?";
const codes = (text, direction = "customer") => buyerRequests(direction, text).map(item => item.code);

test("independent customer requests stay distinct within one message and repetitions are grouped", () => {
  assert.deepEqual(codes([meeting, nda, nda, references].join("\n")), ["nda-return", "meeting-options", "project-references"]);
  assert.deepEqual(codes("请回签保密协议。请提供会议时间。"), ["nda-return", "meeting-options"]);
});

test("quotes, declined requests, outgoing replies and delivery reports are not new buyer requests", () => {
  for (const text of ["No changes.\nFrom: Example\n" + nda, "Thanks.\n> " + meeting,
    "Please do not sign and return the NDA.", "Please ignore the request to share meeting times.",
    "An unsigned NDA is in the sample folder.", "无需回签保密协议。", "The NDA has already been returned."]) {
    assert.deepEqual(codes(text), []);
  }
  assert.deepEqual(codes(meeting, "sales"), []);
  assert.deepEqual(codes(nda, "bounce"), []);
});
