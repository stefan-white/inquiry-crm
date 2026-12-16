import { beforeIdentityQuote, originalParts } from "./identity";

const signoff = /(?:^|\n)\s*(?:thanks\s*(?:&|and)\s*best regards)\b/i;
const statesAttachment = /\b(?:please|kindly)\s+(?:find|see)\s+(?:the\s+)?attach(?:ed|ment)\b|随信附上|请查收附件/i;
const statesSizeLimit = /\b(?:too large to (?:send|attach)|exceeds? (?:the )?(?:message|attachment|mail|email)?\s*size limit)\b|(?:文件|附件).{0,25}(?:太大|超出.{0,10}限制)/i;
const offersAlternateAccess = /\b(?:visit|view|download|access|see)\b[^.!?\n]{0,100}\b(?:website|web site|link)\b|(?:访问|查看|下载).{0,30}(?:链接|网页|网站)/i;

function authoredLines(body: string) {
  return originalParts(beforeIdentityQuote(body)).content.split(signoff, 1)[0]
    .split(/\r?\n/).map(line => line.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean);
}

export function matchesAttachmentResendBody(original: string, resend: string) {
  if (original.length > 12000 || resend.length > 12000) return false;
  const earlier = authoredLines(original);
  const later = authoredLines(resend);
  if (earlier.length < 5 || earlier.length !== later.length) return false;
  const changes = earlier.flatMap((line, index) => line === later[index] ? [] : [index]);
  if (changes.length !== 1) return false;
  const [changed] = changes;
  const sharedLength = earlier.reduce((length, line, index) => length + (index === changed ? 0 : line.length), 0);
  return sharedLength >= 500 && statesAttachment.test(earlier[changed]) &&
    statesSizeLimit.test(later[changed]) && offersAlternateAccess.test(later[changed]);
}
