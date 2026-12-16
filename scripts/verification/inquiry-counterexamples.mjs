// Run with node --import tsx. Each witness uses synthetic inputs and the production function.
import { normalizeAnswer } from "../../src/lib/customer-mail/inquiry-triage.ts";
import { collapseAiRepeats, requestFingerprint } from "../../src/lib/customer-mail/inquiry-repeats.ts";

const answer = normalizeAnswer({
  verdict: "inquiry", confidence: 0.9, reason: " ", title: null, need: null,
  next_step: null, company: null, country: null, product: null, quantity: null,
});
console.log(JSON.stringify({
  assumption: "Every positive inquiry classification has a nonempty need",
  refuted: answer.verdict === "inquiry" && !answer.need?.trim(),
  observed: { verdict: answer.verdict, need: answer.need, reason: answer.reason },
}));

const mail = {
  peer: "buyer@example.invalid", at: "2025-01-01T00:00:00.000Z", kind: "邮件询盘",
  decidedBy: "ai", originalSubject: "Equipment quotation",
  requestFingerprint: requestFingerprint("Please quote forty welding fixtures for the assembly line and include the delivery schedule."),
};
const a = { ...mail, key: "A" }, b = { ...mail, key: "B" };
const kept = [[a, b], [b, a]].map(items => collapseAiRepeats(items).map(i => i.key));
console.log(JSON.stringify({
  assumption: "Reordering duplicates with identical timestamps retains the same original",
  refuted: JSON.stringify(kept[0]) !== JSON.stringify(kept[1]), observed: kept,
}));
