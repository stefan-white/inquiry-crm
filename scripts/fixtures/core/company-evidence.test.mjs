import assert from "node:assert/strict";
import { test } from "node:test";
import { createCompanyReview, uniqueAddresses } from "../../../src/lib/customer-mail/company-evidence.ts";

const companyEvidence = (rows, contacts) => createCompanyReview(contacts)(rows);

const buyer = "buyer@example.com";
const engineer = "engineer@example.com";
const matches = [{ id: 1n, email: buyer }, { id: 2n, email: engineer }];
const addresses = uniqueAddresses(matches);
const request = { id: 10n, sender: engineer, recipients: {}, at: new Date(1000),
  subject: "Request", text: "Please quote\n\n" + "a custom assembly line with the following dimensions. ".repeat(10),
  messageId: "<one@example.com>", bodyKey: "first" };
const later = { id: 20n, sender: buyer, recipients: { cc: [{ address: engineer.toUpperCase() }] },
  at: new Date(2000), subject: "Order", text: "Order attached\n" + request.text.replaceAll("\n", " "),
  messageId: "<two@example.com>", bodyKey: "second" };

test("separate customer records require a unique envelope match, and long repeated text links the earlier original", () => {
  const rows = companyEvidence([request, later, { ...later, id: 21n }], addresses);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].customer, 1n);
  assert.deepEqual(rows[0].recipients, [[2n, "抄送"]]);
  assert.equal(rows[0].quotedId, 10n);
  assert.equal(companyEvidence([request, { ...later, bodyKey: "different" }, later], addresses).length, 2);
});

test("ambiguous, missing and same-record recipients never become shared evidence", () => {
  for (const address of ["unknown@example.com", buyer, "", null]) {
    assert.deepEqual(companyEvidence([{ ...later, recipients: { to: [{ address }] } }], addresses), []);
  }
  for (const email of [buyer, engineer]) {
    const shared = uniqueAddresses([...matches, { id: 3n, email }, ...matches]);
    assert.deepEqual(companyEvidence([request, later], shared), []);
  }
});

test("a short greeting, identical subject, or later timestamp cannot establish a previous quotation", () => {
  for (const source of [{ ...request, text: "Please quote" }, { ...request, at: later.at },
    { ...request, text: "Different dimensions " + request.text, subject: later.subject }]) {
    assert.equal(companyEvidence([source, later], addresses)[0].quotedId, undefined);
  }
});

test("review keeps earlier quotes and duplicate checks between batches but isolates each request", () => {
  const review = createCompanyReview(addresses);
  assert.deepEqual(review([request]), []);
  assert.equal(review([later])[0].quotedId, 10n);
  assert.deepEqual(review([{ ...later, id: 21n }]), []);
  assert.equal(createCompanyReview(addresses)([later])[0].quotedId, undefined);
});
