import { beforeIdentityQuote, originalParts } from "./identity";

type Direction = "customer" | "sales" | "bounce";

const requests = [
  { code: "nda-return", title: "核对保密协议签署和回传要求",
    pattern: /\b(?:please|kindly|could you|would you)\b[^.!?]{0,55}\b(?:sign|execute)\b[^.!?]{0,32}\b(?:return|send back|share)\b[^.!?]{0,45}\b(?:NDA|non[- ]disclosure agreement)\b|请.{0,14}(?:签署并回传|回签).{0,16}(?:保密协议|NDA)/i },
  { code: "meeting-options", title: "核对会议备选日期和时间",
    pattern: /\b(?:please|kindly|could you|would you)\b[^.!?]{0,24}\b(?:share|provide|suggest|send|propose)\b[^.!?]{0,48}\b(?:dates? and times?|time slots?|meeting times?)\b|请.{0,8}(?:提供|告知|确认).{0,16}(?:会议时间|可选会期|备选日期)/i },
  { code: "project-references", title: "核对客户所需的过往项目资料",
    pattern: /\b(?:please|kindly|could you|would you)\b[^.!?]{0,32}\b(?:share|provide|send)\b[^.!?]{0,70}\b(?:previous|past|similar)\b[^.!?]{0,60}\b(?:project references|projects|case studies)\b|请.{0,10}(?:分享|提供|发送).{0,16}(?:过往|类似|以往).{0,12}(?:案例|项目资料)/i },
] as const;

export function buyerRequests(direction: Direction, text: string) {
  if (direction !== "customer") return [];
  const sentences = originalParts(beforeIdentityQuote(text)).content
    .split(/(?:^|\n)\s*(?:>|-----|From:|发件人：)/i, 1)[0]
    .split(/[.!?。！？\n]+/).map(sentence => sentence.trim()).filter(sentence =>
      !/\b(?:not|no longer|never|don['’]t|already|cancelled|canceled|ignore|disregard)\b|不用|无需|不必|取消|不要|暂缓|已完成/i.test(sentence));
  return requests.flatMap(({ code, title, pattern }) => sentences.some(sentence => pattern.test(sentence)) ? [{ code, title }] : []);
}

const buyerChange = /\b(?:please|kindly|could you|we (?:now )?(?:need|require))\b[^.!?\n]{0,100}\b(?:revise|update|change|add|modify|revised|updated|additional)\b[^.!?\n]{0,95}\b(?:specifications?|parameters?|drawings?|dimensions?|configuration|requirements?|quantity|capacity)\b|(?:请|需要|要求).{0,20}(?:修改|新增|调整|更新).{0,24}(?:参数|图纸|规格|产能|数量)/i;
const futureDelivery = /\b(?:we|i)\s+(?:will|shall|plan to)\s+(?:send|provide|share|submit)\b[^.!?\n]{0,95}\b(?:drawings?|layouts?|quotations?|proposals?|specifications?)\b|(?:我们|我司|我方).{0,8}(?:会|将).{0,12}(?:发送|提交|给出|提供).{0,24}(?:图纸|报价|方案|资料)/i;

export function matterMailSignal(direction: Direction, text: string) {
  const body = originalParts(beforeIdentityQuote(text)).content;
  return direction === "customer" && buyerChange.test(body) ? "change" :
    direction === "sales" && futureDelivery.test(body) ? "promise" : null;
}
