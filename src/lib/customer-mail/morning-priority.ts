export const morningPriorities = ["已明确的项目硬节点", "主营新询盘", "已有项目进展", "其他业务线索", "相邻业务", "招标线索"] as const;

const coreBusiness = /焊装|焊接(?:线|单元|工位|夹具)|总装|整车装配|\b(?:body[ -]in[ -]white|body shop|weld(?:ing)? (?:lines?|cells?|fixtures?|jigs?)|final assembly|(?:vehicle|automotive|truck|bus) assembly lines?|(?:CKD|SKD) (?:assembly|plants?|factor(?:y|ies)|projects?))\b|(?:CKD|SKD).{0,10}(?:整厂|工厂|项目|产线|组装)/i;
const adjacentBusiness = /涂装|喷漆|座椅|轮胎|空调|\b(?:PBS|paint(?:ing)? (?:shop|fixtures?|jigs?|lines?)|seat (?:assembly|lines?)|tire lines?|tyre lines?|air conditioning)\b/i;
const milestone = /交单|清关|到港|交付|安装到场|到场安装|交接|\b(?:document submission|customs clearance|port arrival|delivery|installation|handover)\b/i;
const due = /截止|最迟|必须|前完成|前提交|已确认|\b(?:deadline|due|no later than)\b/i;
const explicitDate = /\d{1,2}\s*月\s*\d{1,2}[日号]?|\b\d{1,2}[-/]\d{1,2}\b|今日|今天|明日|明天|本周[一二三四五六日天]|\b(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2})\b/i;
const dateCommitment = new RegExp(`\\b(?:by|before|confirmed for|scheduled for)\\s+(?:the end of\\s+)?(?:${explicitDate.source})`, "i");
const uncertain = /暂定|拟定|待确认|未确认|无法确认|预计|是否|能否|[?？]|\b(?:tentative|proposed|estimated|whether|might|could|TBC|TBD|not (?:yet )?confirmed|no deadline)\b/i;
const progress = /已确认|已提交|已收到|已批准|已签署|已完成|会议安排|\b(?:confirmed|submitted|received|approved|signed|completed|meeting scheduled|revised (?:drawings|specifications))\b/i;
const deliverable = /产能|图纸|方案|样件|报价|会议|文件|协议|合同|排产|\b(?:capacity|drawings?|plans?|proposals?|samples?|quotations?|meetings?|documents?|agreements?|contracts?|specifications?|schedule)\b/i;
const forwarded = /^\s*(?:(?:re|回复)\s*[:：]\s*)*(?:fwd?|转发)\s*[:：]/i;

export function morningPriority(record: {
  label: string;
  subject?: string;
  detail: string;
  excerpt?: string;
  newInquiry: boolean;
}) {
  const { label, subject, detail, excerpt, newInquiry } = record;
  if (label === "招标线索") return 5;
  if (label === "转发线索" || forwarded.test(subject ?? detail)) return 3;
  const thread = ["往来来信", "客户提问", "已发送记录", "多人往来"].includes(label);
  const lines = [subject ?? "", detail, excerpt ?? ""].join("\n").split(/[\r\n。；;]+/);
  if ((thread || newInquiry) && lines.some(line =>
    milestone.test(line) && !uncertain.test(line) &&
      ((due.test(line) && explicitDate.test(line)) || dateCommitment.test(line))
  )) return 0;
  const text = lines.join(" ");
  if (newInquiry && coreBusiness.test(text)) return 1;
  if (thread && lines.some(line => progress.test(line) && deliverable.test(line) && !uncertain.test(line))) return 2;
  return newInquiry && adjacentBusiness.test(text) ? 4 : 3;
}
