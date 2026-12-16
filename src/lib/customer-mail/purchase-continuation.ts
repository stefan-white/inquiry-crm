import { beforeIdentityQuote, originalParts } from "./identity";

export function sameRequestSubject(subject: string) {
  return subject.trim().replace(/^(?:(?:re|fw|fwd|aw|sv|ynt|回复|答复|转发|轉寄)\s*[:：]\s*)+/i, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
}

// Applied only after matching a visible reply chain and the original purchase subject.
export function suppliesPurchaseDetails(body: string) {
  if (!body || body.length > 12000) return false;
  const text = originalParts(beforeIdentityQuote(body)).content;
  if (/\b(?:separate|independent|different|another|additional|new|second|unrelated|other)\b[^.!?\n]{0,45}\b(?:projects?|plants?|factor(?:y|ies)|lines?|rfqs?|inquir(?:y|ies)|orders?|requests?|requirements?|purchases?|equipment|machines?)\b|另一个|另外|独立采购|新项目|新工厂|新增需求|第二条/i.test(text)) return false;
  const specifications = /\b(?:dimensions?|capacity|models?|measurements?|parameters?|specifications?)\b|产能|尺寸|车型|规格|参数/i.test(text);
  const context = /\b(?:our current|we currently|regarding your|as requested|based on these|for (?:our )?(?:review and )?comparison)\b|目前|按要求|补充|根据上述|用于对比/i.test(text);
  return specifications && context && /\d/.test(text);
}
