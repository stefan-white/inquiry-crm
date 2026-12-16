import { z } from "zod";
import { storedAttachmentDetails } from "@/lib/imap/attachment-details";
import { beforeIdentityQuote, emailAddress, originalParts } from "./identity";

const categories = [
  { kind: "报价", pattern: /报价|\b(?:quotations?|quotes?)\b/i },
  { kind: "方案", pattern: /方案|\b(?:proposals?|solutions?|layouts?)\b/i },
  { kind: "图纸", pattern: /图纸|\b(?:drawings?|blueprints?|cad)\b/i },
] as const;
const filenameExtension = /\.(?:pdf|xlsx?|csv|docx?|pptx?|dwg|dxf|stp|step|igs|iges)$/i;
const cadExtension = /\.(?:dwg|dxf|stp|step|igs|iges)$/i;
const attachedStatement = /^(?:(?:please\s+)?(?:find|see)\b[^.!?]{0,90}\battach(?:ed|ments?)\b|(?:i|we)\s+(?:have\s+)?attached\b|attached\s+(?:is|are)\b|请查收(?:随信)?附件|(?:(?:我方|我司|我们)?已)?(?:随信|随邮件)附上|附件(?:是|为))/i;
const revisionToken = /(?:\b(?:rev(?:ision)?|ver(?:sion)?)|版本)\s*[.:：]?\s*v?(\d+(?:\.\d+)*[a-z]?|[a-z])(?![a-z0-9])|\bv(\d+(?:\.\d+)*[a-z]?)(?![a-z0-9])/gi;
const envelopeSchema = z.object({
  to: z.array(z.object({ address: z.string() })), cc: z.array(z.object({ address: z.string() })),
  bccCount: z.number().int().nonnegative().optional(),
});
const receipt = /(?:^|[\n.!。！])\s*(?:(?:thanks|thank you)[,，.! ]+)?(?:(?:(?:we|i)(?:['’]ve|\s+have)?\s+)?(?:received|got)\s+(?:the|your)\s+(?:(?:updated|revised|latest|attached)\s+){0,3}(?:quotations?|quotes?|proposals?|solutions?|layouts?|drawings?|blueprints?|cad)\b|(?:我方|我司|我们)?已收到(?:贵司|贵方|修改后(?:的)?|修订版(?:的)?|最新(?:的)?|新版(?:的)?){0,3}(?:报价|方案|图纸)|(?:报价|方案|图纸)(?:文件|资料)?(?:我方|我司|我们)?已收到)/im;
const needsResend = /(?:\b(?:please|kindly)\s+(?:re[- ]?send|send\b[^.!?\n]{0,75}\bagain)|\b(?:did\s+not|didn['’]t|have\s+not|haven['’]t|has\s+not|hasn['’]t|never|not\s+yet)\s+received?\b|\b(?:cannot|can['’]t|couldn['’]t|could\s+not|unable\s+to)\s+(?:open|download|read)\b|未收到|没收到|无法打开|打不开|请.{0,12}(?:重发|重新发送|再发))/i;
const uncertainReceipt = /[?？]|\b(?:if|once|when|after|whether|not|never|should|expect|hope|please|kindly|confirm|will|would|await|thought|previous|earlier|prior|old)\b|如果|是否|等待|请|还没|并未|尚未|旧版|上一封|上一次/i;

export function deliveryCategory(value: string) {
  const matches = categories.filter(category => category.pattern.test(value.replaceAll(/[_-]/g, " ")));
  return matches.length === 1 ? matches[0].kind : null;
}

type DocumentKind = (typeof categories)[number]["kind"];
export type SentDocument = { name: string; mime: string; kind: DocumentKind };
export type SentDeliveryInput = {
  text: string | null; html: string | null; attachments: unknown; recipients: unknown;
};

function namedRevisions(value: string) {
  return new Set([...value.replaceAll(/[_-]/g, " ").matchAll(revisionToken)]
    .map(match => (match[1] ?? match[2]).toLowerCase()));
}

export function customerDeliveryFeedback(source: Pick<SentDeliveryInput, "text" | "recipients">, mailbox: string) {
  const envelope = envelopeSchema.safeParse(source.recipients);
  if (!envelope.success || envelope.data.to.length !== 1 || envelope.data.cc.length ||
      emailAddress(envelope.data.to[0].address) !== emailAddress(mailbox) || (envelope.data.bccCount ?? 0) > 0) return null;
  if (!source.text?.trim()) return null;
  const body = beforeIdentityQuote(originalParts(beforeIdentityQuote(source.text)).content);
  const document = deliveryCategory(body);
  const revisions = [...namedRevisions(body)];
  if (!document || revisions.length > 1) return null;
  if (needsResend.test(body)) {
    const hasDirectRequest = body.split(/[.!?。！？\n]/).some(line => deliveryCategory(line) === document &&
      needsResend.test(line) && !/\b(?:if|whether)\b|如果|是否/i.test(line));
    return hasDirectRequest ? { kind: "resend", document, revision: revisions[0] ?? null } as const : null;
  }
  if (!uncertainReceipt.test(body) && receipt.test(body)) return { kind: "receipt", document, revision: revisions[0] ?? null } as const;
  return null;
}

export function matchesDeliveryFeedback(file: SentDocument, feedback: NonNullable<ReturnType<typeof customerDeliveryFeedback>>) {
  if (file.kind !== feedback.document) return false;
  if (feedback.revision === null) return true;
  const revisions = namedRevisions(file.name);
  return revisions.size === 1 && revisions.has(feedback.revision);
}

export function deliveryRevision(filename: string) {
  const revisions = namedRevisions(filename);
  return revisions.size === 1 ? [...revisions][0] : null;
}

export function matchesDeliveryCommitment(action: {
  kind: string; title: string; waitFor: string; openedAt: Date | null; responsibleId: bigint | null; completedById: bigint | null;
}, file: Pick<SentDocument, "kind" | "name">, sentAt: Date, assigneeId: bigint) {
  const eligible = (action.kind === "对客承诺" || action.kind === "重发文件") && action.waitFor === "我方" && action.completedById === null &&
    (action.responsibleId === null || action.responsibleId === assigneeId) &&
    (!action.openedAt || action.openedAt <= sentAt) && deliveryCategory(action.title) === file.kind;
  if (!eligible) return false;
  const expected = namedRevisions(action.title);
  if (!expected.size) return true;
  const actual = namedRevisions(file.name);
  return expected.size === 1 && actual.size === 1 && actual.has([...expected][0]);
}

export function sentDeliveryEvidence(source: SentDeliveryInput, customer: string) {
  const parsed = envelopeSchema.safeParse(source.recipients);
  if (!parsed.success) return null;
  const { to, cc, bccCount } = parsed.data;
  if (to.length !== 1 || emailAddress(to[0].address) !== customer || cc.length || (bccCount ?? 0) > 0)
    return { eligible: false, files: [] };
  if (bccCount === undefined) return null;
  const body = beforeIdentityQuote(originalParts(beforeIdentityQuote(source.text ?? ""), source.html ?? "").content);
  const describedKinds = new Set(body.split(/[.!?。！？\n]+/).flatMap(sentence => {
    const line = sentence.trim();
    if (!attachedStatement.test(line)) return [];
    return categories.flatMap(category => category.pattern.test(line) ? [category.kind] : []);
  }));
  const attachments = storedAttachmentDetails(source.attachments);
  const files: SentDocument[] = attachments.flatMap(({ name, mime }) => {
    if (!name || !filenameExtension.test(name) || /[\p{Cc}\p{Cf}]/u.test(name) || /^message\//i.test(mime)) return [];
    const kind = deliveryCategory(name) ?? (cadExtension.test(name) ? "图纸" : null);
    if (!kind || !describedKinds.has(kind) || attachments.filter(item => item.name === name).length !== 1) return [];
    return [{ name, mime, kind }];
  });
  return { eligible: true, files };
}
