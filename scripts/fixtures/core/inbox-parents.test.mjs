import assert from "node:assert/strict";
import test from "node:test";
import { directReplyId } from "../../../src/lib/imap/client.ts";

test("only a single unambiguous direct reply header connects inbox mail", () => {
  const parent = "<AbC+123@example.invalid>";
  assert.equal(directReplyId(" " + parent + " ", parent), parent);
  assert.equal(directReplyId(undefined, parent), parent);
  assert.equal(directReplyId(parent, "<other@example.invalid>"), undefined);
  for (const value of [undefined, "", "Re: RFQ", "<x>", parent + " " + parent, "<" + "a".repeat(512) + "@x>"])
    assert.equal(directReplyId(value), undefined);
});
