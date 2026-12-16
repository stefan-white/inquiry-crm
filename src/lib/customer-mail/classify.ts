import {
  attributedOriginal,
  automaticPeer,
  beforeIdentityQuote,
  businessDomain,
  contactValue,
  type Channels,
  displayText,
  emailAddress,
  envelope,
  type EvidenceKind,
  externalPeer,
  formBuyer,
  forwarded,
  forwardOrigin,
  legacyMailBuyer,
  legacyMailRelay,
  originalParts,
  type ownerIdentity,
  plainMail,
  quote,
  secret,
  signatureCompany,
} from "./identity";
import type { MailSource, Original, Piece, Proof, ReviewBox } from "./types";
import { createHash } from "node:crypto";
import { noticeGuidance } from "./notice-guidance";

// A platform receipt can prove an order was paid even when it supplies no
// buyer mailbox. Require the same order in the envelope subject and authored body.
function tradeReceipt(sender: string, subject: string, original: string) {
  if (!/^[^@]+@notice\.alibaba\.com$/i.test(sender) || /^(?:fw|fwd|re|回复|转发)\s*[:：]/i.test(subject)) return null;
  const order = subject.match(/信用保障订单\s*[#：:]?\s*(\d{8,24})(?!\d)/)?.[1];
  if (!order) return null;
  const receipt = original.match(
    /(?:您的)?信用保障订单\s*(\d{8,24})\s*已收到买家\s*([\p{L}][\p{L} .'-]{1,64}?)\s*支付的(?:预付款|货款)/u,
  );
  if (!receipt || receipt[1] !== order || secret.test(receipt[2])) return null;
  return {
    order,
    buyer: displayText(receipt[2], 64),
    excerpt: displayText(receipt[0].slice(receipt[0].indexOf("已收到")), 92),
  };
}

const automaticSubject =
  /^(?:automatic reply|auto.?reply|out of (?:the )?office|delivery (?:status|failure)|undeliverable|returned mail|read receipt|自动回复|系统退信|已读回执|通知[：:]|回执[：:]|撤回[：:])|\b(?:newsletter|unsubscribe)\b/i;

const pitch =
  /unsubscribe|opt[- ]out|we (?:are (?:a |an )?(?:leading |professional )?(?:manufacturer|supplier) of|can (?:offer|supply) you)|digital marketing|backlinks?|群发邮件|取消订阅|退订|优势航线|货运代理服务/i;

const logistics =
  /freight forward(?:er|ing)|shipping agen(?:t|cy)|customs broker|国际(?:货运|物流)|國際(?:貨運|物流)|物流有限公司|订舱代理/i;

const transportAgent = (peer: string, signature: string) =>
  logistics.test(signature) || /@[^@]*(?:freight|logistics|shipping)\./i.test(peer);

function suppressMail(subject: string, content: string, incoming: boolean) {
  return (
    automaticSubject.test(subject) ||
    secret.test(subject) ||
    (incoming && (pitch.test(content) || marketsSalesServices(subject, content)))
  );
}

const buyerRequest = (v: string) =>
  chinesePurchaseRequest.test(v) ||
  /\b(?:request for (?:quotation|proposal)|RFQ|please (?:quote|send (?:us|me) (?:a |your )?(?:quotation|quote))|we (?:wish|want|need) to (?:purchase|buy))\b/i.test(
    v,
  );

// Rules describe a completed act and the role of the correspondent. A document name,
// forwarded project title, RFQ, proposed payment or booking request is insufficient.
const conditional =
  /(?:\b(?:if|unless|once|until|before|whether|not|never|draft|sample|template|expected to|going to|will|would|should|shall|must|could|can you|have you|have we|when|please confirm (?:if|whether|receipt)|terms of payment)\b|[?？]|尚未|没有|未(?:曾|收|发|付|交|通过)|草案|草稿|样本|如果|如已|是否|计划|预计|拟于|待(?:付|收|发运|确认)|将(?:于|会|安排|发)|请(?:问|提供|确认是否))/i;

const paymentIn =
  /\b(?:we (?:have |had |already )*(?:paid|remitted|transferred) (?:you |the |our |your |an? )*(?:\d+% )?(?:advance(?: payment)?|balance|deposit|payment|invoice)|(?:advance payment|(?:the |our )?payment|deposit|balance payment) (?:has been |was |already )+(?:made|done|paid|transferred|remitted)|(?:L\/?C|letter of credit) (?:has been |was )+(?:issued|opened)|we (?:have |already )*(?:issued|opened) (?:the |an? )?(?:L\/?C|letter of credit))\b|(?:我司|我方|我们|我公司).{0,8}已(?:支付|付清|汇出|汇付).{0,8}(?:预付款|订金|定金|尾款|货款)|(?:信用证|信用證)已(?:开立|开出|開立)/i;

const paymentOut =
  /\b(?:we (?:have |had |already )*received (?:your |the |full |advance |balance |down |initial |final )+(?:payment|deposit|remittance)|(?:payment|deposit|funds) (?:has |have )?been (?:credited|received) (?:in|to|by) (?:our|us))\b|(?:已(?:经)?收到.{0,12}(?:预付款|定金|订金|尾款|货款)|(?:货款|定金|订金|预付款|尾款|信保款).{0,8}已(?:到[账帐]|收讫))/i;

const shippingOut =
  /\b(?:(?:we (?:have |already )*(?:shipped|dispatched)|(?:goods|equipment|machine|parts|cargo|shipment) (?:has been|have been|were|was) (?:shipped|dispatched|loaded on board))\b(?:[ \t]+(?:the|your|goods|equipment|machine|parts|cargo|shipment|to you)\b){0,5}|(?:attached (?:is |are )?(?:the |our )?|(?:please )?(?:find|see) (?:the )?attached (?:the )?)(?:final |original |released |signed |scanned )*(?:bill of lading|air waybill|B\/L\b|AWB\b|packing list)|(?:booking|space) (?:has been |was )+(?:confirmed|released))|(?:报关放行单请查收|报关单和放行单|(?:提单|放舱单|装箱单|空运单).{0,6}(?:见附件|请查收|已签发)|(?:已(?:经)?(?:于.{0,35}?)?(?:装船|发运|装箱发运|安排发往|发往|发货|寄出)|舱位已(?:确认|放出)|已放舱))/i;

const shippingIn =
  /\b(?:we (?:have |already )*(?:received|taken delivery of) (?:your |the |our )*(?:machines?|equipment|shipment|goods|fixtures?|consignment)|(?:your|the) (?:equipment|shipment|machine) (?:has |had )?arrived (?:at|in) our (?:factory|plant|warehouse))\b|(?:我司|我们|我方).{0,6}已(?:经)?收到.{0,8}(?:设备|夹具|整线|贵司发来的货物)/i;

const service =
  /\b(?:spare parts?|replacement parts?|parts? (?:manual|list)|technical question about (?:a|the) product|repair parts?|after[- ]sales|breakdown|repair|warranty claim)\b|备件|备品|维修(?:用)?配件|零件手册|售后|維修配件/i;

const installed =
  /\b(?:you (?:previously |have |had )*(?:supplied|delivered|installed|sold) (?:to us|at our|in our|us)|(?:supplied|installed|delivered) by (?:you|your company)|we (?:have |had |previously )*(?:purchased|bought|received) (?:from you|.{1,50} from you)|(?:your|the) (?:equipment|machine|line) installed (?:at|in) our)\b|(?:之前|此前|曾经?|原来|已).{0,6}(?:采购过|购买过|从贵司采购|购入).{0,32}(?:设备|夹具|生产线)|(?:贵司|你[们司]).{0,8}(?:交付|提供|供应|安装)的.{0,16}(?:设备|生产线|夹具)|已交付的.{0,12}(?:设备|产线|线体)/i;

const acceptance =
  /\b(?:we (?:have )?(?:signed|approved) (?:the )?(?:final |site )?acceptance (?:report|certificate)|(?:site|final) acceptance (?:test )?(?:has been |was )+(?:completed|signed|passed))\b|(?:开箱验收(?:已完成|通过|单已签[字署])|已(?:签署|签字确认).{0,10}验收单|(?:设备|产线|生产线)(?:已通过|完成)验收)/i;

const complaint = /(?:QRQC|停线|停線|line stoppage|production line (?:is down|has stopped))/i;

const specificFault =
  /(?:线体|产线|工位|吊具|夹具|设备).{0,35}(?:脱落|断裂|卡死|损坏|停线)|(?:machine|equipment|fixture|line) .{0,24}(?:broke down|stopped working)/i;

const previousPurchase =
  /\b(?:product we previously purchased\s+from (?:your company|you)|we (?:purchased|bought) (?:a |the |your )?(?:jig|machine|equipment|fixture|axle).{0,30}(?:years? (?:back|ago)|from you)|equipment we are using was installed (?:in )?(?:19|20)\d{2})\b/i;

const lost =
  /\bwe (?:have |already )*(?:chosen|selected|switched to|went with|awarded (?:the |this )?(?:order|contract) to) (?:another|a different|other) (?:supplier|vendor)\b|(?:我们|我司|我方|本项目).{0,10}(?:已(?:经)?(?:选择|选定|改用|更换)(?:了)?(?:其他|另一家|别家)供应商|已与其他供应商签约)/i;

function completedAct(input: { subject: string; content: string; signature: string; incoming: boolean }) {
  const { subject, content, signature, incoming } = input;
  if (
    !content ||
    forwarded.test(subject) ||
    suppressMail(subject, content, incoming) ||
    (incoming && logistics.test(signature))
  )
    return null;
  // Quoted headers, signatures and past-tense subjects repeated on every reply
  // never stand in for the author's statement.
  const unfolded = content.replace(/([^\n.!?。！？;；:：])\n(?=[^\s>])/g, "$1 ");
  const lines = unfolded
    .split(/[\n。；;]+|(?<=[?？!！])\s+|(?<=\.)\s+(?=[A-Z])/u)
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    !/^(?:re|aw|回复|答复)\s*[:：]/i.test(subject) &&
    !conditional.test(content) &&
    /attached|enclosed|签收|见附件|随附|请查收/i.test(content)
  )
    lines.push(subject);
  const outcome = (kind: EvidenceKind, match: string) => ({ kind, excerpt: displayText(match) });
  for (const sentence of lines) {
    const line = sentence.replace(/[,，]\s*(?=预计|后续|we will\b|please (?:see|check|advise|confirm)\b).*$/i, "");
    if (conditional.test(line) || secret.test(line)) continue;
    const loss = incoming && line.match(lost);
    if (loss) return outcome("明确丢单", loss[0]);
    const payment = line.match(incoming ? paymentIn : paymentOut);
    if (payment) return outcome("到账 / 信用证", payment[0]);
    const shipment = line.match(incoming ? shippingIn : shippingOut);
    const shippingDraft = /draft|provisional|草稿|样本|草案/i.test(subject) && !/\bfinal\b|已签发|最终版/i.test(line);
    if (
      shipment &&
      !shippingDraft &&
      !/samples?|brochures?|documents? (?:by|via)|寄出.{0,4}(?:样品|合同|发票)|(?:合同|发票|样品).{0,5}已寄出/i.test(
        line,
      )
    ) {
      const end = (shipment.index ?? 0) + shipment[0].length;
      const detail = shipment[0] + line.slice(end, end + 42).split(/[,，;；]/)[0];
      if (
        !/^we (?:have |already )*(?:shipped|dispatched)\b/i.test(shipment[0]) ||
        /\b(?:containers?|cartons?|equipment|machines?|parts?|goods|jigs?|fixtures?|axles?|order|shipment)\b/i.test(
          detail,
        )
      )
        return outcome("发运 / 单据", detail);
    }
    const accepted = line.match(acceptance);
    if (accepted) return outcome("验收 / 质量", accepted[0]);
    const identifiedProduct =
      /\b(?:e-?axle|motor|jig|gearbox|equipment|machine)\b.{0,40}\b(?:\d+[\s-]?(?:kw|nm|ton)|[a-z]{2,6}\d{2,})\b/i.test(
        unfolded,
      );
    const priorSupport =
      incoming && identifiedProduct && !/\b(?:another supplier|elsewhere|competitor)\b/i.test(unfolded)
        ? line.match(/technical question about (?:a|the) product we previously purchased/i)
        : null;
    const equipment = line.match(installed) || (incoming ? line.match(previousPurchase) : null) || priorSupport;
    if (equipment && (service.test(subject) || lines.some((s) => service.test(s)))) {
      const need = (unfolded.match(service) || subject.match(service))![0];
      return outcome("存量设备售后", equipment[0].includes(need) ? equipment[0] : equipment[0] + " · " + need);
    }
    const fault = line.match(specificFault);
    if (incoming && (complaint.test(subject) || complaint.test(line)) && (fault || equipment)) {
      return outcome(
        "验收 / 质量",
        (fault || equipment)![0] + " · " + (content.match(complaint) || subject.match(complaint))![0],
      );
    }
  }
  return null;
}

function regionNames() {
  const countryNames = new Set<string>(["UK", "USA", "UAE", "Türkiye", "Viet Nam", "P.R. China"]);
  for (const lang of ["en", "zh"]) {
    const names = new Intl.DisplayNames([lang], {
      type: "region",
      fallback: "none",
    });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const n = names.of(String.fromCharCode(a, b));
        if (n && n.length > 2) countryNames.add(n);
      }
  }

  return countryNames;
}

const byName = new Map([...regionNames()].map((n) => [n.toLowerCase(), n]));

function statedCountry(original: string, signature: string) {
  const field = original
    .match(/^(?:country(?:\s*\/\s*region)?|国家(?:\s*\/\s*地区)?|国家地区)\s*[:：][ \t]*([^\n]{2,50})$/im)?.[1]
    .trim();
  if (field && /^[\p{L} .()'-]{2,50}$/u.test(field)) return field;
  const located = original.match(
    /\b(?:we are based in|our (?:company|factory) is (?:located |based )in)\s+([\p{L} .'-]{2,50}?)(?:[,.!\n]|$)/iu,
  )?.[1];
  const tokens = [located || "", ...signature.split(/[\n,;|]/)].map((s) =>
    s
      .trim()
      .replace(/[.。]$/, "")
      .toLowerCase(),
  );
  const names = new Set(tokens.map((s) => byName.get(s)).filter(Boolean));
  return names.size === 1 ? [...names][0]! : null;
}

const normalizedTopic = (s: string) =>
  topic(s.replace(/^(?:(?:re|fw|fwd|aw|sv|回复|答复|转发|轉寄)\s*[:：]\s*)+/i, ""))
    .trim()
    .toLowerCase();

const excluded = new Set(["promotion", "tender", "notice", "internal"]);

const products: [RegExp, string][] = [
  [/\b(?:welding|weld) (?:lines?|cells?)\b|焊装线|焊接线/i, "焊装线"],
  [/\b(?:jigs?|fixtures?|tooling)\b|工装|夹具|检具/i, "工装夹具"],
  [/\b(?:assembly|assembling) (?:lines?|systems?)\b|装配线|总装线/i, "装配线"],
  [/\b(?:production|manufacturing) lines?\b|生产线/i, "生产线"],
  [/\b(?:e[- ]?)?axles?\b|车桥|车轴|电驱桥/i, "车桥"],
  [/\b(?:chassis|suspensions?)\b|底盘|悬架/i, "底盘 / 悬架"],
  [/\b(?:conveyors?|conveying systems?)\b|输送(?:线|机|系统)/i, "输送设备"],
  [/\b(?:paint(?:ing)? (?:line|shop)|coating line)s?\b|涂装线/i, "涂装线"],
  [/\b(?:spare|replacement) parts?\b|备件|维修配件/i, "备件"],
];

const commercial =
  /\b(?:equipments?|machin(?:e|ery)|weld(?:ing)?|CKD|SKD|quot(?:e|ation)|RFQs?|purchase order|specifications?|lead time|proforma|technical proposal)\b|设备|生产线|采购|报价|交货期|技术方案/i;

function factsFor(
  peer: string,
  name: string | null,
  subject: string,
  body: string,
  incoming: boolean,
  kinds: Set<string>,
  form: boolean,
  attributedPurchase = false,
) {
  const parts = originalParts(body);
  const authored = parts.content.trim();
  const kind = refineWeakMail(subject, body, form)?.type ?? mailRole(peer, subject, authored)?.type;
  if (
    (kind && excluded.has(kind)) ||
    suppressMail(normalizedTopic(subject) || subject, authored, incoming) ||
    (!attributedPurchase && transportAgent(peer, parts.signature))
  )
    return null;
  const equipment = products
    .filter(([rule]) => rule.test(subject + "\n" + authored))
    .map(([, v]) => v)
    .join("、");
  const business = !!equipment || commercial.test(subject + "\n" + authored);
  const ask =
    buyerRequest(authored) ||
    (!/^\s*(?:re|aw|回复|答复)\s*[:：]/i.test(subject) && buyerRequest(subject)) ||
    kind === "inquiry" ||
    kinds.has("inquiry") ||
    (business &&
      /(?:could you|can you|please|kindly|we need|interested in|请|询价|求购).{0,65}(?:pric|quot|specification|catalog|purchase|购买|报价|价格|参数)/i.test(
        authored,
      ));
  const act = completedAct({ subject, content: authored, signature: parts.signature, incoming });
  const substantial =
    !!act ||
    ((business || ask) &&
      authored.replace(/\s/g, "").length >= 10 &&
      !/^(?:hi|hello|dear [^,]{1,45},)?\s*(?:thanks?(?: you)?|received|noted|收到|谢谢)[.!。,\s]*$/i.test(authored));
  const requestLine = authored
    .split(/\n+|(?<=[.!?。？！])\s+/)
    .map((v) => v.trim())
    .find(
      (line) =>
        buyerRequest(line) ||
        /(?:please|kindly|could you|can you|we (?:need|would like)|interested in|请|询价|求购|需要)/i.test(line),
    );
  const summary = ask
    ? displayText(requestLine || authored.replace(/^(?:dear|hello|hi) [^,\n]{0,40},\s*/i, "") || subject, 155)
    : "";
  const excerpt = displayText(authored.slice(0, 850), 500);
  const signature = displayText(parts.signature.slice(0, 500), 260);
  return {
    company: incoming ? signatureCompany(parts.original, parts.signature, peer) : null,
    contact: incoming
      ? (contactValue(name) ??
        contactValue(parts.original.match(/^(?:contact(?: name)?|name|联系人)\s*[:：][ \t]*([^\n]+)/im)?.[1]))
      : null,
    country: incoming ? statedCountry(parts.original, parts.signature) : null,
    equipment,
    summary,
    ask,
    business,
    substantial,
    act,
    authoredExcerpt: incoming ? excerpt : "",
    snippet: incoming ? [displayText(subject, 110), excerpt, signature].filter(Boolean).join("\n") : "",
  };
}

type Facts = NonNullable<ReturnType<typeof factsFor>>;

export type Signal = {
  peer: string;
  lane: string;
  kind: "public" | "forward" | "in" | "out" | "receipt";
  thread: string;
  proof: Proof;
  key: string;
  facts: Facts;
  mid: string;
  parent: string;
  quotedTopic?: string;
  fileIds?: string[];
};

type Message = {
  key: string;
  mid: string;
  sender: string;
  subject: string;
  body: string;
  name: string | null;
  to: Set<string>;
  cc: Set<string>;
  bcc: Set<string>;
  parent: string;
  boxes: Set<string>;
  receivedBoxes: Set<string>;
  kinds: Set<string>;
  fileIds: Set<string>;
  proof: Proof;
};

export type UnmatchedForward = { thread: string; proof: Proof; lanes: string[] };

function signals(m: Message, c: Channels, unresolved: UnmatchedForward[]): Signal[] {
  const { subject, sender, body } = m;
  const thread = normalizedTopic(subject);
  const recipients = new Set([...m.to, ...m.cc, ...m.bcc]);
  const lanes = [...new Set([...recipients, ...m.receivedBoxes])].filter((a) => c.lanes.has(a));
  const operations = c.publicBoxes.has(sender);
  const common = { key: m.key, proof: m.proof, mid: m.mid, parent: m.parent, thread: thread || m.key };
  if (
    operations &&
    lanes.length &&
    (forwarded.test(subject) || quote.test(body)) &&
    (m.boxes.has(sender) || lanes.some((l) => m.receivedBoxes.has(l) || (m.boxes.has(l) && recipients.has(l))))
  ) {
    const origin = forwardOrigin(body, subject, c);
    if (!origin) {
      unresolved.push({ thread: thread || m.key, proof: m.proof, lanes });
      return [];
    }
    const facts = factsFor(
      origin.peer,
      origin.name,
      normalizedTopic(origin.subject),
      origin.body,
      true,
      new Set(),
      origin.form,
    );
    // The enclosing internal delivery is often triaged as a relay notice. The business
    // classification here belongs to the quoted buyer's own words.
    if (!facts || [...m.kinds].some((k) => k === "promotion" || k === "tender")) return [];
    // The author of the enclosing mail is operations. Its quoted claims never establish a deal.
    return lanes.map((lane) => ({
      ...common,
      lane,
      kind: "forward",
      quotedTopic: normalizedTopic(origin.subject),
      peer: origin.peer,
      facts: { ...facts, act: null },
    }));
  }
  const receivedBy = [...m.boxes].filter(
    (e) =>
      (recipients.has(e) || (!recipients.size && m.receivedBoxes.has(e))) && (c.publicBoxes.has(e) || c.lanes.has(e)),
  );
  const receipt = receivedBy.length && tradeReceipt(sender, subject, originalParts(body).original);
  if (receipt) {
    const peer = "order-" + digest(sender.split("@")[1] + "|" + receipt.order + "|" + receipt.buyer.toLowerCase());
    const facts = factsFor(peer, null, "", "", true, new Set(), false)!;
    return [
      {
        ...common,
        lane: "",
        peer,
        kind: "receipt",
        facts: { ...facts, contact: receipt.buyer, act: { kind: "到账 / 信用证", excerpt: receipt.excerpt } },
      },
    ];
  }
  if ([...m.kinds].some((k) => excluded.has(k))) return [];
  const form = formBuyer(sender, subject, body, c);
  const incoming = !!form || (externalPeer(sender, c) && !legacyMailRelay(sender));
  const sent = !form && c.lanes.has(sender) && m.boxes.has(sender);
  const quotedReply = /^(?:re|aw|回复|答复)\s*[:：]/i.test(subject);
  if ((!incoming && !sent) || (forwarded.test(subject) && !quotedReply)) return [];
  const external = [...recipients].filter((p) => externalPeer(p, c));
  const peer = incoming ? form?.peer || sender : external[0];
  if (!peer || (sent && (external.length !== 1 || !m.to.has(peer) || m.bcc.size > 0))) return [];
  const facts = factsFor(peer, form ? null : m.name, subject, form?.body ?? body, incoming, m.kinds, !!form);
  if (!facts) return [];
  const fileIds = incoming ? [...m.fileIds] : undefined;
  if (sent) return [{ ...common, peer, facts, kind: "out", lane: sender }];
  // A salesperson only copied on a thread has not personally taken it over.
  return receivedBy
    .filter((lane) => c.publicBoxes.has(lane) || m.to.has(lane))
    .map((lane) => ({
      ...common,
      peer,
      facts,
      fileIds,
      lane,
      kind: c.publicBoxes.has(lane) ? "public" : "in",
    }));
}

// Evaluate the sender's own words, after callers have removed quoted correspondence.
function marketsSalesServices(subject: string, content: string) {
  const text = subject + "\n" + content;
  // Two signals are required: the product being sold is sales support, and the
  // sender offers it to the recipient. A buyer can mention AI or CRM in a real RFQ.
  const service =
    /(?:AI|外贸)\s*(?:获客|拓客|营销|助手)|开发信|询盘(?:转化|管理|获客)|海外(?:买家|采购商)(?:名单|数据库)|外贸意向客户|全自动开发|开发精准客户|lead generation|buyer database/i;
  const offer =
    /(?:帮(?:助)?|为)(?:您|你|贵司|贵公司).{0,14}(?:获客|拓客|(?:找|开发|获取|对接).{0,8}(?:客户|买家|采购商))|(?:免费|预约|约.{0,8}分钟)(?:试用|演示)|每天.{0,6}元|按线索量计价|(?:只要|仅需).{0,12}元(?:每月|[/／]月)|(?:try|book|schedule) (?:our |a )?(?:free )?(?:trial|demo)|we (?:can )?help you (?:find|reach|generate)/i;
  return service.test(text) && offer.test(text);
}

// A workflow feature such as “询盘转化” is not an act of purchasing.
const chinesePurchaseRequest =
  /(?:我司|我方|我们|本公司).{0,8}(?:拟采购|需采购|需要采购|计划采购|想采购|想购买|需要订购)|(?:我司|我们)(?:有|的)(?:海外|终端)?客户(?:需要|求购|拟采购).{0,16}(?:车桥|底盘|客车|生产线|夹具|设备)|请(?:给|寄给|发给)(?:我|我们).{0,14}(?:目录|报价|技术参数)|(?:我们|我司).{0,12}(?:寻找|寻求).{0,18}(?:集成商|设备供应商)|(?:请|烦请|能否|可否).{0,16}(?:报价|提供.{0,6}(?:价格|交期|参数|规格|目录|样本)|发.{0,8}(?:参数|目录|报价单))|(?:想|需要)(?:采购|购买)|求购|(?:采购数量|需求数量)\s*[:：]?\s*\d|(?:车桥|底盘|客车|焊装线|夹具|生产线|设备)(?:项目)?询价(?:[，。？！：:\s]|$)/;

// Refine weak first-pass signals. Do not turn an unknown message into a negative decision.
type SecondPass = { type: "inquiry" | "notice" | "promotion" | "tender" | "internal"; reason: string };

function refineWeakMail(subject: string, text: string, form: boolean): SecondPass | undefined {
  const raw = text.slice(0, 14000),
    field =
      form &&
      raw.match(
        /^\s*(?:your message|message(?: content)?|询盘内容|留言内容)\s*[:：]([^]*?)(?=\n\s*(?:---|equipment\s*:|date\s*:|time\s*:|page url\s*:)|(?![^]))/im,
      );
  // Take the sender's own request, not the thread it quotes, the form title, links or signature.
  const body = (field ? field[1] : raw)
    .split(/(?:^|\n)\s*(?:>|On [^\n]{4,250}wrote:|From:|发件人[:：]|[-_]{5,}|best regards\b|kind regards\b)/im)[0]
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const line = form ? body : subject + " " + body;
  const out = (type: SecondPass["type"], reason: string) => ({ type, reason });
  if (
    form &&
    /(?:production launch verification|not a real customer request|do not follow up|launch test)/i.test(
      body + " " + (raw.match(/^\s*name:\s*(.*)$/im)?.[1] ?? ""),
    )
  )
    return out("notice", "官网上线测试，原件留存");
  if (
    /(?:kindly|please)\s+(?:send|provide|submit) (?:us )?(?:your |the |a )?(?:project |technical )?proposal|please confirm (?:on )?(?:the feasibility|whether we can proceed)|what (?:are|is) the (?:tentative )?(?:vessel|shipping|shipment|delivery) dates?|(?:want|looking|plan) to (?:build|start|establish).{0,55}(?:factory|assembly line).{0,150}(?:please|help)|can you provide an engineer.{0,130}(?:manufactur|factory)|(?:SKD|CKD).{0,150}assembly lines?.{0,1200}(?:explore a potential partnership|preliminary discussions)|(?:cell for spot welding|spot welding.{0,80}sealant application)|(?:có nhu cầu đặt hàng|kiểm tra bản vẽ).{0,130}(?:JIG|báo giá)|(?:想跟贵司询价|向贵司询价|请贵司报价).{0,35}(?:设备|产线|工装)|(?:请贵司|诚邀贵司).{0,24}(?:参与投标|提交投标文件)|(?:保密协议|技术协议).{0,35}(?:请填写回传|请签署.{0,10}回传)/i.test(
      body,
    )
  )
    return out("inquiry", "客户提出具体采购、工程支持、交付或项目文件请求");
  if (
    /(?:公开招标|招标公告|招标编号|公告征集符合要求|中国招标采购网|谈判采购公告|采购方式.{0,5}公开招标|采购项目采购公告)/i.test(
      body,
    )
  )
    return out("tender", "公开采购公告，保留投标线索，无需向通知邮箱回信");
  if (
    /(?:auditors? of|audit confirmation request|auditor.s email|催\s*收\s*函|应收账款提醒|电子发票|电子报销凭证)/i.test(
      line,
    )
  )
    return out("internal", "财务或审计往来，供内部核对");
  if (/Microsoft Teams meeting/i.test(raw) && (!body || /^(?:fyi[, ]+pl join|dear sirs,? agenda:)/i.test(body)))
    return out("internal", "项目会议邀请，保留会议信息");
  if (
    /(?:站点监控实例|邮箱验激活|可用性告警|数字证书管理服务产品通知|阿里云备案|WP Mail SMTP Summary|SGAC\) - Acknowledg|Notification of Electronic Visit Pass|your account summary for|cathay membership|验证您的.{0,10}账户)/i.test(
      line,
    )
  )
    return out("notice", "系统、账号或行程通知，无销售回复事项");
  if (form) {
    // A short price question alone is insufficient evidence of spam.
    if (
      /^(?:[A-Za-z0-9]{14,40})$/.test(body) &&
      ((body.match(/[A-Z][a-z]|[a-z][A-Z]/g) || []).length >= 3 || /[A-Z]{4}\d{3}/.test(body))
    )
      return out("promotion", "表单仅含无需求内容的随机串");
    if (
      /jackpot|promo code|crypto signals|playstation 5|\$50,000,000|2026 rolls-royce phantom|lamborghini aventador|freeb2bdata|intimate photos|singles? (?:girls|women|ladies)|hot profiles|instant flirting|slot terminology|payday loan|secured personal loan|borrowing (?:options|needs)|vardenafil|wellorena|disability insurance|luxury advisor guides|A VPN changes/i.test(
        body,
      )
    )
      return out("promotion", "表单内容为无关推广");
    if (
      /(?:receive updates by email|confirm my subscription|interested in your mailing list|send me (?:news and )?updates)/i.test(
        body,
      )
    )
      return out("notice", "订阅或资讯请求，无产品采购事项");
  }
  if (
    !form &&
    /(?:SEO (?:proposal|opportunit)|websit[e].{0,50}(?:Google rankings|SEO|organic traffic)|(?:visibility|rank.{0,12}) on Google|top position in Google|(?:1st page on|page #1 on) Google|need a new website or a redesign|low keyword visibility|found some errors on your website|we can help improve visibility|custom mobile app for your|page #1.{0,85}(?:send you|customers))/i.test(
      line,
    )
  )
    return out("promotion", "对方推销网站或营销服务");
  if (
    !form &&
    /(?:I haven.t heard back|I am waiting for your response)/i.test(body) &&
    /page #1[^]{0,85}new customers[^]{0,85}send you the price list/i.test(raw)
  )
    return out("promotion", "追销搜索排名服务");
  if (
    !form &&
    /(?:would it be okay if I sent|can I send you a price offer|shall I share my proposal|may I send you a price offer|send the pricing and additional information)/i.test(
      body,
    ) &&
    /(?:SEO|website|rank(?:ing)?s?|organic traffic|web design)/i.test(raw)
  )
    return out("promotion", "对方在追销先前的营销报价");
  if (
    /(?:leiratkoz|hírlevél|kedvezményesen|készlet erejéig|kattintson (?:ide|az)|Lassú a régi gépe|Vállalkozásfejleszt|több százezer forint kedvezmény|exkluzív termékválogatás|fél évig fél áron|lakossági pályázat|pályázati útmutató)/i.test(
      line + " " + raw.slice(-1500),
    )
  )
    return out("promotion", "刊物、优惠或补助推广");
  if (
    /(?:WP Mail SMTP|ISO Survey.{0,20}Live|AB D?AS NEWS|Abdas News|Connect your AI and get answers)/i.test(
      line + " " + raw.slice(-2000),
    )
  )
    return out("notice", "软件或行业资讯邮件");
  if (/still using.{0,30}email address.{0,100}receive.{0,18}previous email/i.test(body))
    return out("internal", "仅询问地址是否有效，身份与业务背景待确认");
  if (
    /(?:西门子经销商.{0,40}(?:销售|代理|合作|供应|西门子)|我是.{0,30}(?:的|授权)经销商.{0,80}(?:代理|供应|主营|推介)|差旅机票合作|海外市场先机|我们开发并生产|我们公司主要开发和生产|物流合作咨询|提供.*月结垫资|我们出算法|市场需求调查|求职|为该.*展位|国际物流解决方案|工业机器人.{0,8}管线包|焊接外协合作|market entry.{0,30}regulatory compliance|official stand designers|we could support your visit|industrial automation intent data|邮箱使用体验|introducing your new dashboard|welcome to novita ai)/i.test(
      line,
    )
  )
    return out("promotion", "供应商、推广、调研或其他非采购联系");
}

// Direction matters: a seller asking to send pricing isn't a customer asking for it.
function mailRole(from: string, subject: string, text: string, html = "") {
  const body = text.replace(/\s+/g, " ").slice(0, 7000),
    line = subject + " " + body;
  const out = (type: string, reason: string) => ({ type, reason });
  if (/^(?:test|测试)\s+.{0,230}(?:写道|原邮件)/i.test(body.trim()) && /@(?:legacy|staff|primary)\.example\.invalid$/i.test(from))
    return out("internal", "内部测试转发；客户原件另行跟踪");
  if (/^\s*[_\s]*Microsoft Teams meeting\s+Join:/i.test(body))
    return out("internal", "会议邀请已留存，不重复要求业务员确认时间");
  if (
    /@(?:gmail|hotmail|outlook)\.com$/i.test(from) &&
    !text.trim() &&
    /sourcing\.made-in-china\.com/i.test(html) &&
    /tr\.ee\//i.test(html)
  )
    return out("internal", "平台身份与寄件地址不符；请从平台核对，不回复这个地址");
  if (
    /(?:offer|support).{0,50}manufacturing subcontractor|propos.{0,45}buying.and.selling.{0,25}operation/i.test(
      body,
    )
  )
    return out("internal", "供应商或渠道合作提案，供采购或商务评估");
  if (
    /(?:SEO|AEO).{0,45}(?:服务|packages|proposal)|(?:SEO|Google rankings).{0,120}(?:would you like|following up)|graphic design.{0,50}web develop.{0,200}(?:web package|website design)|offerings.{0,30}home decor|Instagram.{0,15}growth service|verified database.{0,40}manufacturers.{0,200}pricing/i.test(
      line,
    ) &&
    /我曾给您|我们基于|our SEO|share (?:our|the|a)|we offer|we’d be happy|following up|send you|our offerings|growth service|counts.{0,12}pricing/i.test(
      line,
    )
  )
    return out("promotion", "对方在销售服务、推广资讯或追销，不是客户采购请求");
}

const day = 86400000;

function purchaseSignals(subject: string, text: string) {
  // Ignore forwarded requests, signatures, contact details and form metadata.
  const body = text.split(
    /(?:^|\n)\s*(?:>|On .{3,220} wrote:|-{2,}\s*(?:Original Message|原始邮件)|From:.*\n(?:.*\n){0,2}Sent:|best regards\b|kind regards\b|--\s*\n|page url:|user agent:)/im,
  )[0];
  const msg = (subject + " " + body.slice(0, 3500)).replace(/\s+/g, " ");
  const tests: [RegExp, number, string][] = [
    [
      /\b(?:rfq|quotations?|quote|pricing|unit price|request for proposal|tender|cotizaci[oó]n|devis)\b|询价|报价|单价|招标/i,
      18,
      "询价或招标",
    ],
    [
      /\b(?:purchase orders?|ready to (?:order|buy)|place (?:an |the )?order|procurement plan)\b|采购订单|准备下单|采购计划/i,
      18,
      "采购计划或订单",
    ],
    [
      /\b\d[\d,.]*\s*(?:pcs|pieces?|units?|sets?|pairs?|axles?|buses|trucks?)\b|(?:quantity|qty|采购数量|数量)\s*[:：=]?\s*[1-9]\d*|\d+\s*(?:套|台|辆|件)/i,
      13,
      "写明采购数量",
    ],
    [
      /\b(?:lead time|delivery (?:date|time|schedule)|target date|deadline|incoterms?|FOB|CIF)\b|交货期|交期|交付时间|到岸价/i,
      10,
      "交期或贸易条款",
    ],
    [
      /\b(?:drawing|specifications?|datasheets?|part number|part no\.|model number)\b|技术参数|图纸|规格型号/i,
      7,
      "技术规格",
    ],
  ];
  const hits = tests.filter(([re]) => re.test(msg));
  return {
    intent: Math.min(
      50,
      hits.reduce((n, x) => n + x[1], 0),
    ),
    labels: hits.map((x) => x[2]),
  };
}

function rankFirst(at: Date, signals: ReturnType<typeof purchaseSignals>, requests: number, now: Date) {
  const age = Math.floor((+now - +at) / day);
  const time =
    age < -1
      ? 0
      : age <= 14
        ? 42
        : age <= 30
          ? 36
          : age <= 90
            ? 29
            : age <= 180
              ? 21
              : age <= 365
                ? 14
                : age <= 730
                  ? 7
                  : 1;
  const score = time + signals.intent + (requests > 1 ? 6 : 0);
  const tier = age >= -1 && age <= 180 && score >= 55 ? 1 : score >= 32 ? 2 : 3;
  const reasons = [...signals.labels, ...(requests > 1 ? ["多次询盘"] : [])];
  return { score, tier, at, reason: reasons.join("、") || "一般采购咨询", age };
}

type RiskLevel = "high" | "medium" | "low";

type MailPriority = "high" | "medium" | "low";

type MailReviewLevel = "invalid" | "normal" | "important";

interface MailInsightInput {
  fromAddress: string;
  fromName?: string | null;
  subject?: string | null;
  textContent?: string | null;
  receivedAt?: Date | string | null;
  customerId?: string | null;
  customerRiskLevel?: RiskLevel | null;
  customerStatus?: string | null;
}

interface MailRuleReviewResult {
  reviewLevel: MailReviewLevel;
  priority: MailPriority;
  category: string;
  summary: string;
  reason: string;
  suggestedAction: string;
  needsReply: boolean;
  isImportant: boolean;
  hasLeadValue: boolean;
  hitRules: string[];
}

const IMPORTANT_KEYWORDS = [
  "inquiry",
  "enquiry",
  "quotation",
  "quote",
  "pricing",
  "price",
  "rfq",
  "sample",
  "catalog",
  "spec",
  "specification",
  "order",
  "purchase",
  "payment",
  "urgent",
  "asap",
  "reply",
  "meeting",
  "合同",
  "询价",
  "报价",
  "价格",
  "样品",
  "规格",
  "采购",
  "订单",
  "付款",
  "尽快",
  "回复",
  "会议",
];

const POSITIVE_KEYWORDS = [
  "interested",
  "confirmed",
  "approved",
  "proceed",
  "please send",
  "need quote",
  "客户已回复",
  "有明确意向",
  "需要报价",
  "确认",
  "通过",
  "感兴趣",
  "buyer",
  "contact supplier",
  "send quotation",
  "product details",
];

const NEGATIVE_KEYWORDS = [
  "unsubscribe",
  "newsletter",
  "promotion",
  "marketing",
  "expiring",
  "expire",
  "remote login reminder",
  "账户安全",
  "即将过期",
  "please do not reply",
  "do not reply",
  "广告",
  "促销",
  "退订",
  "system notification",
  "platform notification",
  "member notice",
];

const SERVICE_SENDER_PATTERNS = [
  "no-reply",
  "noreply",
  "notice@",
  "notification@",
  "feedback@",
  "@service.",
  "@notice.",
];

const STRONG_NOTIFICATION_SENDER_PATTERNS = [
  "feedback@email.alibaba.com",
  "feedback@service.alibaba.com",
  "feedback@notice.alibaba.com",
  "alisourcepro@service.alibaba.com",
  "notify@email.alibaba.com",
  "notification@",
  "noreply@",
  "no-reply@",
];

const ALIBABA_PLATFORM_NOTICE_SENDERS = [
  "feedback@email.alibaba.com",
  "feedback@service.alibaba.com",
  "feedback@notice.alibaba.com",
  "alisourcepro@service.alibaba.com",
];

const SYSTEM_NOTICE_KEYWORDS = [
  "账户安全",
  "remote login reminder",
  "即将过期",
  "报价权益",
  "received new messages from buyers",
  "please do not reply",
  "本邮件发送地址仅用于发送通知",
  "退订此类邮件",
  "alibaba.com service team",
  "message center",
  "system generated",
  "member notification",
  "buyer has viewed your profile",
  "received new inquiry recommendations",
  "rfq matched for you",
  "visitor alert",
];

const NON_SALES_OPERATION_SENDER_PATTERNS = ["ct_confirm@trip.com", "@trip.com", "@ctrip.com", "@szamlazz.hu"];

const NON_SALES_OPERATION_KEYWORDS = [
  "机票审批申请",
  "机票催审批",
  "机票改签审批",
  "携程商旅",
  "班加罗尔-示例城",
  "新加坡-示例城",
  "示例城-上海",
  "台北-示例城",
  "沈阳-示例城",
  "示例城-吉隆坡",
  "海得拉巴-班加罗尔",
  "flight approval",
  "trip.com",
  "linkedin 的发票",
  "linkedin 发票",
  "linkedin invoice",
  "linkedin order",
  "ecommerce web design",
  "e-commerce web design",
  "web design",
  "seo service",
  "digital marketing",
  "audit report..",
  "audit report..!",
  "fedezd fel a számlázz",
  "számlázz.hu",
  "online dating",
  "online-dating",
  "sex auf",
  "telegram.ph",
  "w7phone.ru",
];

const ALIBABA_BROADCAST_KEYWORDS = [
  "received new messages from buyers",
  "received new inquiry recommendations",
  "rfq matched for you",
  "buyer has viewed your profile",
  "visitor alert",
  "message center",
  "member notification",
  "member notice",
  "alibaba.com service team",
  "quote rights",
  "权益提醒",
  "推荐给您",
  "推荐询盘",
  "推荐采购需求",
  "平台提醒",
];

const ALIBABA_LEAD_DETAIL_KEYWORDS = [
  "buyer name",
  "company name",
  "contact person",
  "phone",
  "telephone",
  "mobile",
  "whatsapp",
  "email",
  "country",
  "quantity",
  "message content",
  "product name",
  "采购数量",
  "联系人",
  "电话",
  "手机号",
  "邮箱",
  "国家",
  "公司名称",
  "需求数量",
  "留言内容",
  "产品名称",
];

const CUSTOMER_INTENT_KEYWORDS = [
  "buyer message",
  "buyer inquiry",
  "contact supplier",
  "request for quotation",
  "rfq",
  "send me your quotation",
  "sample request",
  "looking for",
  "interested in your product",
  "请发送报价",
  "请提供报价",
  "想了解",
  "采购需求",
  "询盘",
];

const ACTIONABLE_BUSINESS_KEYWORDS = [
  "quantity",
  "qty",
  "moq",
  "lead time",
  "delivery",
  "shipment",
  "shipping",
  "payment term",
  "payment terms",
  "quotation sheet",
  "send quotation",
  "send your quotation",
  "unit price",
  "target price",
  "price list",
  "sample request",
  "order details",
  "规格要求",
  "交期",
  "发货",
  "付款条件",
  "付款方式",
  "起订量",
  "数量",
  "样品申请",
  "产品规格",
];

const REQUEST_KEYWORDS = ["?", "please", "could you", "can you", "烦请", "请问", "请尽快"];

function normalizeText(value?: string | null) {
  return (value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function normalizeAlibabaSubject(value: string) {
  return value
    .replace(
      /^\[alibaba inquiry notification\]\s+.+?\s+has sent you an inquiry$/i,
      "[alibaba inquiry notification] buyer has sent you an inquiry",
    )
    .replace(
      /^\[alibaba inquiry notification\]\s+.+?\s+has sent you a message$/i,
      "[alibaba inquiry notification] buyer has sent you a message",
    )
    .replace(
      /^\[alibaba notification\]\s+your manager has assigned you an inquiry from\s+.+$/i,
      "[alibaba notification] your manager has assigned you an inquiry",
    )
    .replace(
      /^\[alibaba notification\]\s+your manager has signed you an inquiry from\s+.+$/i,
      "[alibaba notification] your manager has assigned you an inquiry",
    )
    .replace(
      /^\[alibaba inquiry notification\]\s+.+?\s+from\s+.+?\s+has sent you an inquiry$/i,
      "[alibaba inquiry notification] buyer has sent you an inquiry",
    )
    .replace(
      /^you received new messages from buyers yesterday\. please check your messages\.$/i,
      "alibaba buyers sent new messages yesterday",
    );
}

export function normalizeMailSubject(value?: string | null) {
  if (!value) return "";

  let nextValue = value.trim();
  const prefixPattern = /^((re|fw|fwd|aw|sv)\s*:\s*|回复\s*:\s*|转发\s*:\s*|答复\s*:\s*)+/i;

  while (prefixPattern.test(nextValue)) {
    nextValue = nextValue.replace(prefixPattern, "").trim();
  }

  nextValue = normalizeAlibabaSubject(nextValue);

  return nextValue.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 255);
}

function truncateText(value: string, max = 80) {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function includesAny(text: string, keywords: string[]) {
  return keywords.some((keyword) => text.includes(keyword));
}

function buildMailCategory(text: string) {
  if (includesAny(text, ["quotation", "quote", "pricing", "price", "报价", "价格"])) {
    return "报价机会";
  }
  if (includesAny(text, ["order", "purchase", "payment", "采购", "订单", "付款"])) {
    return "订单推进";
  }
  if (includesAny(text, ["sample", "catalog", "spec", "询价", "规格", "样品"])) {
    return "产品询盘";
  }
  if (includesAny(text, NEGATIVE_KEYWORDS)) {
    return "营销通知";
  }
  return "常规沟通";
}

function analyzeMailRuleReview(input: MailInsightInput): MailRuleReviewResult {
  const normalizedFromAddress = normalizeText(input.fromAddress);
  const combinedText = normalizeText([input.subject, input.textContent].filter(Boolean).join(" "));
  const reasons: string[] = [];
  const hitRules: string[] = [];
  let score = 0;
  let needsReply = false;
  const hasImportantKeywords = includesAny(combinedText, IMPORTANT_KEYWORDS);
  const hasRequestKeywords = includesAny(combinedText, REQUEST_KEYWORDS);
  const hasPositiveKeywords = includesAny(combinedText, POSITIVE_KEYWORDS);
  const hasNegativeKeywords = includesAny(combinedText, NEGATIVE_KEYWORDS);
  const isServiceSender = includesAny(normalizedFromAddress, SERVICE_SENDER_PATTERNS);
  const isStrongNotificationSender = includesAny(normalizedFromAddress, STRONG_NOTIFICATION_SENDER_PATTERNS);
  const hasSystemNoticeKeywords = includesAny(combinedText, SYSTEM_NOTICE_KEYWORDS);
  const hasNonSalesOperationKeywords = includesAny(combinedText, NON_SALES_OPERATION_KEYWORDS);
  const isNonSalesOperationSender = includesAny(normalizedFromAddress, NON_SALES_OPERATION_SENDER_PATTERNS);
  const isNonSalesOperation =
    hasNonSalesOperationKeywords ||
    isNonSalesOperationSender ||
    marketsSalesServices(
      input.subject || "",
      (input.textContent || "").split(
        /(?:^|\n)\s*(?:>|On [^\n]{5,250}wrote:|[-_]{2,}\s*(?:Original Message|Forwarded Message|原始邮件|转发邮件)|发件人[:：]|From:)/im,
      )[0],
    );
  const hasCustomerIntentKeywords = includesAny(combinedText, CUSTOMER_INTENT_KEYWORDS);
  const isAlibabaPlatformNoticeSender = ALIBABA_PLATFORM_NOTICE_SENDERS.includes(normalizedFromAddress);
  const isAlibabaNotificationSender =
    normalizedFromAddress.endsWith("@notice.alibaba.com") ||
    normalizedFromAddress.endsWith("@service.alibaba.com") ||
    normalizedFromAddress.endsWith("@email.alibaba.com");
  const hasAlibabaBroadcastKeywords = includesAny(combinedText, ALIBABA_BROADCAST_KEYWORDS);
  const hasAlibabaLeadDetails = includesAny(combinedText, ALIBABA_LEAD_DETAIL_KEYWORDS);
  const hasActionableBusinessKeywords = includesAny(combinedText, ACTIONABLE_BUSINESS_KEYWORDS);
  const hasRealLeadSignals =
    hasAlibabaLeadDetails || hasActionableBusinessKeywords || (hasRequestKeywords && hasCustomerIntentKeywords);
  const looksLikeAlibabaBroadcast = isAlibabaPlatformNoticeSender && hasAlibabaBroadcastKeywords && !hasRealLeadSignals;
  const hasCustomerIntent =
    hasImportantKeywords || hasRequestKeywords || hasPositiveKeywords || hasCustomerIntentKeywords;
  const effectiveCustomerIntent = hasCustomerIntent && !looksLikeAlibabaBroadcast && !isNonSalesOperation;
  const canEscalateToImportant =
    !looksLikeAlibabaBroadcast &&
    !isNonSalesOperation &&
    (hasActionableBusinessKeywords ||
      hasAlibabaLeadDetails ||
      (hasImportantKeywords && (hasRequestKeywords || hasPositiveKeywords || hasCustomerIntentKeywords)) ||
      (hasCustomerIntentKeywords && hasRequestKeywords) ||
      !!input.customerId);
  if (hasImportantKeywords && !looksLikeAlibabaBroadcast) {
    score += 3;
    reasons.push("邮件包含询价、报价、订单或紧急沟通信号");
    hitRules.push("important_keywords");
  }

  if (hasRequestKeywords) {
    score += 1;
    needsReply = true;
    reasons.push("内容中出现明确提问或回复请求");
    hitRules.push("reply_request");
  }

  if (hasPositiveKeywords && effectiveCustomerIntent) {
    score += 1;
    reasons.push("客户意向或推进信号较强");
    hitRules.push("positive_signal");
  }

  if (hasCustomerIntentKeywords && effectiveCustomerIntent && !hitRules.includes("important_keywords")) {
    score += 2;
    reasons.push("邮件包含明确的客户询盘或采购意图");
    hitRules.push("customer_intent");
  }

  if (hasRealLeadSignals && !looksLikeAlibabaBroadcast) {
    score += 1;
    reasons.push("邮件中出现了可跟进的客户字段或明确业务动作");
    hitRules.push("real_lead_signal");
  }

  if (isNonSalesOperation) {
    score -= 6;
    needsReply = false;
    reasons.unshift("邮件更像内部差旅、第三方服务、推广或可疑非销售邮件");
    hitRules.push("non_sales_operation");
  }

  if (hasNegativeKeywords || (isServiceSender && !effectiveCustomerIntent)) {
    score -= 3;
    reasons.push("更像通知或营销邮件");
    hitRules.push("notification_or_marketing");
  }

  if (looksLikeAlibabaBroadcast) {
    score -= 5;
    reasons.unshift("阿里通知邮件更像平台广播，未识别出可跟进的客户线索");
    hitRules.push("alibaba_broadcast");
  }

  if ((hasSystemNoticeKeywords || isStrongNotificationSender) && !effectiveCustomerIntent) {
    score -= 4;
    reasons.unshift("邮件更像平台通知、系统提醒或营销触达");
    hitRules.push("system_notice");
  }

  if (input.customerId) {
    score += 1;
    reasons.push("该邮件已关联现有客户");
    hitRules.push("linked_customer");
  }

  if (input.customerRiskLevel === "high") {
    score += 1;
    reasons.push("关联客户当前已处于高风险状态");
    hitRules.push("high_risk_customer");
  }

  if (input.customerStatus === "成交") {
    score -= 1;
    hitRules.push("closed_customer");
  }

  let priority: MailPriority = score >= 4 ? "high" : score >= 2 ? "medium" : "low";

  let reviewLevel: MailReviewLevel;
  if (
    hitRules.includes("alibaba_broadcast") ||
    hitRules.includes("system_notice") ||
    hitRules.includes("non_sales_operation") ||
    (hitRules.includes("notification_or_marketing") && score <= 0)
  ) {
    reviewLevel = "invalid";
  } else if (priority === "high" && canEscalateToImportant) {
    reviewLevel = "important";
  } else {
    reviewLevel = "normal";
  }

  const benefitReminder =
    isAlibabaNotificationSender &&
    /报价权益.{0,16}过期|即将过期的报价权益|quotation (?:credits?|rights?).{0,20}expir/i.test(input.subject || "");
  if (benefitReminder) {
    priority = "low";
    reviewLevel = "invalid";
    needsReply = false;
    reasons.unshift("平台报价权益到期提醒，没有买家请求");
    hitRules.push("platform_benefit_reminder");
  } else if (isAlibabaPlatformNoticeSender) {
    priority = priority === "low" ? "low" : "medium";
    reviewLevel = "normal";
    needsReply = false;
    reasons.unshift("阿里平台询盘通知需要到阿里后台查看真实买家信息，不适合直接建档");
    hitRules.push("alibaba_platform_inquiry_notice");
  }

  const hasLeadValue =
    reviewLevel !== "invalid" &&
    !isAlibabaNotificationSender &&
    !looksLikeAlibabaBroadcast &&
    (hasRealLeadSignals ||
      hasCustomerIntentKeywords ||
      (hasImportantKeywords && (hasRequestKeywords || hasPositiveKeywords)) ||
      !!input.customerId);

  const category = benefitReminder
    ? "平台权益提醒"
    : isAlibabaPlatformNoticeSender
      ? "阿里询盘通知"
      : reviewLevel === "invalid"
        ? "无效邮件"
        : buildMailCategory(combinedText);
  const summarySource = truncateText(
    (input.subject || input.textContent || "未提取到有效摘要").replace(/\s+/g, " ").trim(),
  );

  const suggestedAction = benefitReminder
    ? "自动留存，无需回复。"
    : isAlibabaPlatformNoticeSender
      ? "建议进入阿里后台查看买家真实资料和询盘内容，确认后再决定是否建档。"
      : reviewLevel === "invalid"
        ? "建议降权处理，可归档或忽略。"
        : priority === "high"
          ? "建议优先查看并尽快回复，必要时同步客户状态和下一步跟进。"
          : priority === "medium"
            ? "建议今日内处理，并确认是否需要报价、样品或进一步沟通。"
            : "建议常规归档或稍后统一处理。";

  return {
    reviewLevel,
    priority,
    category,
    summary: summarySource,
    reason: reasons[0] || "当前邮件未识别出强烈的优先处理信号",
    suggestedAction,
    needsReply,
    isImportant: reviewLevel === "important",
    hasLeadValue,
    hitRules,
  };
}

export const digest = (s: string) => createHash("sha256").update(s).digest("hex");

// Preserve the case-sensitive RFC Message-ID; do not infer a parent from quoted text.
function messageReference(value: unknown) {
  if (typeof value !== "string") return null;
  const id = value.trim().match(/^<([^<>\s]+@[^<>\s]+)>$/)?.[1];
  return id ? digest(id) : null;
}

const address = (s: string) => s.trim().toLowerCase();

const valid = (s: string) => /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(s) && s.length <= 254;

const internal = (s: string, box: string) =>
  s === box || /@(?:[\w-]+\.)*(?:staff\.example\.invalid|primary\.example\.invalid|equipment\.example\.invalid|factory\.example\.invalid|global\.example\.invalid)$/i.test(s);

const system =
  /^(?:no[-_.]?reply|mailer-daemon|postmaster|notifications?|bounce[s+.-]*|auto[-.]?reply)(?:[+@.\-])|@(?:[\w-]+\.)*(?:alibaba\.com|made-in-china\.com|trip\.com|qiye\.163\.com|facebookmail\.com|linkedin\.com|instagram\.com)$/i;

const automatic =
  /^(?:automatic reply|auto(?:matic)?[- ]?reply|out of (?:the )?office|delivery (?:status|failure)|undeliverable|returned mail|read receipt|自动回复|系统退信|已读回执)/i;

const senderPitch =
  /unsubscribe|opt[- ]out|群发邮件|取消订阅|退订|we (?:are (?:a |an )?(?:leading |professional )?(?:manufacturer|supplier)|speciali[sz]e in)|we (?:can |would like to )?(?:offer|supply) you|promote your website|link building|search engine optimization/i;

const product =
  /\b(?:axles?|buses|bus|chassis|weld(?:ing)?|conveyor|assembly line|production line|spare parts?|CKD|SKD|trucks?|vehicles?|equipment|machines?|trailers?|suspension|catalog(?:ue)?|products?|specifications?)\b|车桥|车轴|客车|生产线|装配线|焊装|配件|设备|整车/i;

const purchaseRequest =
  /\b(?:RFQs?|request for (?:a )?(?:quot(?:e|ation)|proposal)|(?:please|kindly|can you|could you|would you|i (?:need|want)|we (?:need|want)).{0,85}\b(?:quot(?:e|ation)|pric(?:e|ing)|offer|catalog(?:ue)?|specifications?|lead time|delivery time|availability|technical details)|(?:looking for|interested in|want to (?:buy|purchase)|need to (?:buy|purchase))|how much|send (?:us|me) (?:a |your )?(?:quote|price|catalog))\b|demande de (?:prix|devis)|solicitud de cotizaci[oó]n|solicito cotizaci[oó]n|запрос цены/i;

const requestsPurchase = (s: string) => chinesePurchaseRequest.test(s) || purchaseRequest.test(s);

const commercialMail =
  /\b(?:quot(?:e|ation)|price|pricing|RFQ|tender|purchase order|proforma|MOQ|lead time)\b|报价|价格|采购|交货期/i;

const ask = /\?|？|please (?:advise|confirm|update|respond)|any update|waiting for your|请(?:确认|回复|告知)/i;

function topic(s: string) {
  return normalizeMailSubject(s.replace(/(?:回复|答复|转发)\s*：/g, "Re:")).replace(
    /^\s*(?:\(无主题\)|无主题|no subject)\s*$/,
    "",
  );
}

type EvidenceMail = {
  kind: string;
  sender: string;
  subject: string;
  text?: string;
  html?: string;
  messageId: string;
  occurredAt: Date;
  recipients?: unknown;
};

type EvidenceMailbox = {
  id: bigint;
  userId: bigint;
  email: string;
  archiveGeneration: number;
};

const recipientAddresses = (xs: unknown) =>
  Array.isArray(xs) ? xs.map((x) => address(typeof x === "string" ? x : String(x?.address ?? ""))).filter(valid) : [];

export function evidence(b: EvidenceMailbox, m: EvidenceMail, archiveId: bigint | null = null) {
  const source = address(m.sender);
  const legacy = m.kind === "inbox" && legacyMailBuyer(source, m.subject, m.text ?? "");
  if (legacy) m = { ...m, sender: legacy.peer, text: legacy.body };
  const box = address(b.email),
    from = address(m.sender),
    subject = m.subject.trim().slice(0, 500);
  if (!["inbox", "custom", "archive", "sent"].includes(m.kind) || automatic.test(subject) || !valid(from)) return null;
  const original = (m.text || "")
    .slice(0, 14000)
    .split(
      /(?:^|\n)(?:\s*>|\s*On [^\n]{5,250}wrote:|\s*-+\s*(?:original message|原始邮件)|\s*From:\s.*\n(?:.*\n){0,3}\s*Sent:)/im,
    )[0];
  const body = original.split(/\n\s*(?:--\s*\n|best regards\b|kind regards\b|sent from my\b)/i)[0].slice(0, 3500);
  const rec = m.recipients as { to?: unknown; cc?: unknown } | null;
  let peer = from,
    type: string,
    reason: string;
  if (m.kind === "sent" || (["custom", "archive"].includes(m.kind) && from === box)) {
    if (from !== box || /^(?:fw|fwd|转发)\s*[:：]/i.test(subject)) return null;
    const external = [...new Set(recipientAddresses(rec?.to).filter((x) => !internal(x, box)))];
    if (
      external.length !== 1 ||
      recipientAddresses(rec?.cc).some((x) => !internal(x, box) && x !== external[0]) ||
      system.test(external[0])
    )
      return null;
    peer = external[0];
    type = "out";
    reason = "已发送给该联系人";
  } else {
    const form =
      /^(?:\s*(?:message|message content|your message|留言内容|询盘内容)\s*[:：])/im.test(original) &&
      /(?:网站|留言|表单|wordpress|elementor|new message from|contact form|website inquiry|form submission)/i.test(
        subject + " " + original,
      );
    let content = body;
    const relay = internal(from, box) || system.test(from);
    if (relay && form) {
      const fields = [
        ...new Set(
          Array.from(
            original.matchAll(/^\s*(?:your e-?mail|e-?mail(?: address)?|客户邮箱|邮箱)\s*[:：]\s*([^\s<>;,]+)/gim),
            (x) => address(x[1]),
          ),
        ),
      ];
      if (fields.length === 1 && valid(fields[0]) && !internal(fields[0], box) && !system.test(fields[0]))
        peer = fields[0];
      content =
        original
          .split(/^\s*(?:message|message content|your message|留言内容|询盘内容)\s*[:：]/im)[1]
          ?.split(/\n(?:---|date:|time:|page url:|user agent:|remote ip:)/i)[0]
          .slice(0, 2000) || "";
    }
    if (relay && peer === from) {
      if (!form && !/(?:sent you an inquiry|收到.{0,6}询盘|inquiry from|buyer inquiry)/i.test(subject)) return null;
      peer = "";
      type = "review";
      reason = "中转通知，需核实买家身份";
    } else if (marketsSalesServices(form ? "" : subject, content)) {
      type = "promotion";
      reason = "发件人推销获客服务";
    } else {
      if (senderPitch.test(content) || automatic.test(topic(subject))) return null;
      const scan = (form ? "" : topic(subject)) + " " + content.replace(/\s+/g, " ");
      const ruled = analyzeMailRuleReview({
        fromAddress: peer,
        subject: form ? "" : subject,
        textContent: content,
      });
      if (ruled.reviewLevel === "invalid") return null;
      const intent =
        requestsPurchase(scan) &&
        (product.test(scan) ||
          commercialMail.test(scan) ||
          /询价|询盘|cotizaci[oó]n|demande de devis|запрос цены/i.test(scan));
      // A quoted subject alone does not turn "thank you" into another outstanding inquiry.
      if (
        intent &&
        (!/^(?:re|aw|sv|回复|答复)\s*[:：]/i.test(subject) || requestsPurchase(content) || ask.test(content))
      ) {
        type = "inquiry";
        reason = form ? "网站表单：买家地址和采购需求" : "采购或报价请求";
      } else if (!relay && ask.test(content)) {
        type = "ask";
        reason = "客户提问";
      } else if (
        (form && content.trim()) ||
        ((product.test(scan) || commercialMail.test(scan)) &&
          ruled.hasLeadValue &&
          !/^\s*(?:re|回复)\s*[:：]/i.test(subject))
      ) {
        type = "possible";
        reason = "有业务信号，采购意图待核实";
      } else {
        type = "in";
        reason = "客户来信";
      }
    }
  }
  if (type === "possible" || type === "ask" || type === "in") {
    const refined = refineWeakMail(subject, m.text ?? "", peer !== from);
    if (refined) {
      type = refined.type;
      reason = refined.reason;
    }
  }
  const role = m.kind === "inbox" ? mailRole(from, subject, m.text ?? "", m.html ?? "") : undefined;
  if (role) {
    type = role.type;
    reason = role.reason;
  }
  const fingerprint = digest(JSON.stringify([m.messageId, from, peer, subject, +m.occurredAt]));
  return {
    replyParent: type === "out" ? messageReference((m.recipients as { inReplyTo?: unknown })?.inReplyTo) : null,
    userId: b.userId,
    accountId: b.id,
    generation: b.archiveGeneration,
    fingerprint,
    peer,
    type,
    reason,
    subject,
    occurredAt: m.occurredAt,
    archiveId,
  };
}

// Intake may only add a first contact for a new message, never from a quoted purchase
// or a stored conversation whose References headers were not collected.
export function inboxEvidence(box: EvidenceMailbox, mail: EvidenceMail, threadReply?: boolean) {
  const event = evidence(box, mail);
  if (!event || event.type !== "in" || mail.kind !== "inbox" || threadReply !== false ||
      event.peer !== emailAddress(mail.sender) || automaticPeer(event.peer) ||
      forwarded.test(event.subject) || /^(?:re|aw|sv|回复|答复)\s*[:：]/i.test(event.subject)) return event;
  const authored = originalParts(beforeIdentityQuote((mail.text || "").slice(0, 14000))).content;
  if (!authored || salesOffer.test(authored) || solicitsBuyer.test(authored) || nonRequest.test(authored) ||
      priorProject.test(authored) || /\b(?:cancel(?:led|ed)?|on hold|postponed|no longer|not proceeding)\b/i.test(authored))
    return event;
  // Use the same original sentence as the inquiry calendar. A subject or a
  // reference to another company's purchasing plans is insufficient.
  const request = buyerLine(authored, event.subject)?.trim();
  if (!request || !/^(?:we (?:are )?|i (?:am )?)plan(?:ning)? to (?:purchase|buy)\b/i.test(request) ||
      !industrialItem.test(request) || !explicitRequest.test(request)) return event;
  return { ...event, type: "inquiry", reason: "客户明确说明设备采购计划" };
}

// Multi-party mail documents contact, but cannot prove a particular inquiry was answered.
export function mailEvents(b: EvidenceMailbox, m: EvidenceMail, id: bigint | null = null) {
  const one = evidence(b, m, id);
  if (one) return [one];
  if (
    !["sent", "custom", "archive"].includes(m.kind) ||
    address(m.sender) !== address(b.email) ||
    automatic.test(m.subject)
  )
    return [];
  const r = m.recipients as { to?: unknown; cc?: unknown } | null;
  const participants = [...new Set([...recipientAddresses(r?.to), ...recipientAddresses(r?.cc)])].filter(
    (p) => !internal(p, address(b.email)) && !system.test(p),
  );
  if (!participants.length || participants.length > 12) return [];
  return participants.map((peer) => ({
    userId: b.userId,
    accountId: b.id,
    generation: b.archiveGeneration,
    fingerprint: digest(
      JSON.stringify([m.messageId, address(m.sender), peer, m.subject.trim().slice(0, 500), +m.occurredAt]),
    ),
    peer,
    replyParent: /^(?:fw|fwd|转发)\s*[:：]/i.test(m.subject)
      ? null
      : messageReference((m.recipients as { inReplyTo?: unknown })?.inReplyTo),
    type: "shared",
    reason: "多人往来或转发，回复对象待核对",
    subject: m.subject.trim().slice(0, 500),
    occurredAt: m.occurredAt,
    archiveId: id,
  }));
}

export const intakeVersion = "customer-intake-v8";

export type Occurrence = { peer: string; key: string; piece: Piece };

type Admission = { signal: Signal; inquiry: boolean; reason: "客户询盘" | "人工转交" | "已有项目往来" };

const announcement =
  /\b(?:newsletters?|monthly digest|membership renewal|annual general assembly|dear (?:members|subscribers)|register for (?:our|the) (?:event|webinar)|(?:automatic(?:ally)?|system)[ -](?:forward(?:ing|ed)?|notification)|(?:lead|inquiry|enquiry|conversation) (?:has been |was |is )?(?:re)?assigned)\b|会员通讯|会费通知|订阅简报|系统(?:自动)?(?:转发|分配|通知)|(?:询盘|商机|线索|客户).{0,9}(?:被转移|已分配至|重新分配)/i;

const salesOffer =
  /\b(?:we (?:can |would (?:like|love) to )?(?:offer|send|supply) (?:you|our)|(?:would you like|may I send|can I send).{0,40}(?:our|my|a) (?:quot|catalog|price)|(?:please|kindly) (?:see|review|find).{0,22}(?:our (?:quot|brochure|catalog)|our prices))|欢迎(?:向我司)?询价|我司.{0,16}(?:供应|主营).{0,40}(?:优惠|询价|报价给您)/i;

const explicitRequest =
  /\b(?:(?:please|kindly|can you|could you|would you)\s+(?:also\s+)?(?:quote\b|(?:send|give|provide|share|advise|confirm|tell).{0,55}\b(?:price|pricing|quot(?:e|ation)|lead time|specifications?|catalog(?:ue)?|technical (?:details|proposal)|delivery time))|(?:what(?:'s| is| are)|how much).{0,36}(?:price|cost|lead time)|(?:I|we|our (?:client|customer))\s+(?:are |is |would be )?(?:need(?:s)?|seek(?:ing)?|want(?:s)?|looking for|interested in|plan(?:ning)? to (?:buy|build|purchase)).{0,75}(?:equipment|machin(?:e|ery)|weld|assembly|line|axle|fixture|plant|CKD|SKD|quotation|catalog|conveyor|chassis))|请问.{0,24}(?:价格|交期|参数)|咨询.{0,12}(?:采购|设备价格|交货期)/i;

const priorProject =
  /\b(?:we (?:have |already )?(?:approved|accepted|signed|placed|issued|confirmed) (?:your |our |the )(?:quotation|purchase order|order|technical proposal|(?:revised )?drawings?|contract)|our (?:existing )?(?:order|contract|project).{0,50}(?:delivery|installation|commissioning|shipment))|(?:我方|我司|我们)已(?:确认|签署|批准).{0,14}(?:订单|报价|图纸|合同)|我司已向贵司下单/i;

const projectEvidence =
  /\b(?:equipment|machin(?:e|es|ery)|assembly|welding|fixtures?|CKD|SKD|axles?|chassis|production line|technical (?:proposal|specifications?|drawings?)|quotations?|purchase order|engineering|(?:plant|factory) (?:layout|design))\b|设备|焊装|装配|生产线|图纸|技术方案|工装|询价|采购单/i;

const projectExchange =
  /\b(?:drawings?|requirements?|technical|production|commissioning|installation|feasibility|specifications?|layout|proposal|quotations?|your offer|our (?:order|project))\b|图纸|技术|需求|参数|方案|验收|交期|合同/i;

const nonRequest =
  /\b(?:do not|don't|never|no longer)\s+(?:need|want|require|wish)|(?:无需|不需|不要)(?:采购|购买|报价)/i;

const solicitsBuyer =
  /\b(?:send|share|submit|provide)\s+(?:(?:me|us|your|the|an?|any|future)\s+){0,4}(?:RFQs?|enquir(?:y|ies)|inquir(?:y|ies)|purchase requirements)\b|请.{0,6}(?:发来|提供).{0,6}(?:您的询价|贵司采购需求)/i;

const routingNotice =
  /\b(?:lead|inquiry|enquiry|conversation)\s+(?:(?:has been|was|is)\s+)?(?:re[ -]?assign(?:ed|ment)|assigned|transferred)\b|(?:询盘|商机|线索|客户).{0,10}(?:被转移|已分配至|重新分配)/i;

function labelledCustomer(note: string) {
  const addresses = new Set(
    [
      ...note.matchAll(
        /^(?:customer e-?mail|lead e-?mail|buyer e-?mail|客户邮箱|买家邮箱)\s*[:：]\s*<?([^\s<>]+)>?\s*$/gim,
      ),
    ].map((m) => m[1].toLowerCase()),
  );
  return addresses.size === 1 ? [...addresses][0] : "";
}

export function explicitHandoff(raw: string, subject: string) {
  const note = originalParts(beforeIdentityQuote(raw)).content.trim();
  if (
    !note ||
    announcement.test(subject + "\n" + note) ||
    routingNotice.test(subject + "\n" + note) ||
    /\b(?:do not|don't) (?:contact|follow)|(?:不要|无需|请勿)跟进/i.test(note)
  )
    return false;
  // A short instruction is enough when the caller also verifies an external original
  // (or a labelled customer address) and a direct operations-to-sales envelope.
  if (
    /^(?:[\p{L} .'-]{1,30}[,，：:]\s*)?(?:(?:请|麻烦|烦请)跟进(?:一下)?|(?:please|kindly) follow[ -]?up)[。.!！\s]*$/iu.test(
      note,
    )
  )
    return true;
  return /(?:请|麻烦|烦请).{0,24}(?:跟进|联系|对接|承接|处理|接手|回复).{0,28}(?:客户|线索|询盘|项目|对方)|(?:这(?:个|条|位)|以下|该)(?:客户|询盘|线索).{0,24}(?:请|交给|由你).{0,10}(?:跟进|回复|处理|联系)|\b(?:please|kindly|can you|could you)\s+(?:take (?:over|ownership of)|follow[ -]?up(?: with| on)?|contact|handle|call|reply to)\s+(?:(?:this|the|our|that|new|external|prospective)\s+){0,3}(?:customer|client|buyer|lead|enquiry|inquiry|prospect|project)\b/i.test(
    note,
  );
}

// Older requests often describe a plant the buyer is building or invite a supplier to bid.
const industrialItem = /\b(?:assembly|assemble|CKD|SKD|EMS|jigs?|fixtures?|conveyors?|chassis|production lines?|manufacturing (?:plant|facility)|(?:shower|rain|vehicle) test|equipment|machin(?:e|ery)|welding|body shop|motorized|anti[ -]spatter)\b|[设設][备備]|[产產]([线線]|工[廠厂])|[组組][装裝][线線]|[焊銲][装裝接]|[夹夾]具|工[装裝]|[车車][间間]/i;
const buyerProjectIntent = /\b(?:(?:we|I|our (?:company|plant|factory)) (?:would like to (?:set[ -]?up|establish|build|discuss)|(?:are |am )?(?:working on (?:establishing|setting up)|looking (?:for )?(?:a |an )?(?:system|supplier)|seeking solutions)|(?:plan|intend) to (?:build|purchase|establish))|enquir[yi] (?:related to|regarding|for)|(?:please|kindly).{0,55}(?:to discuss|submit (?:a |your )?quotation)|(?:could|can|would) you.{0,40}(?:submit (?:a |your )?quotation|produce (?:different|such)|supply (?:these|such))|(?:would this|is this).{0,50}(?:enough for|suitable for))|(?:我司|敝司|我方|我们|我們|本公司).{0,35}(?:規劃建設|规划建设|正在筹建|正在籌建|擬採購|拟采购|计划采购)|(?:邀[请請][贵貴]司.{0,12}(?:[竞競]标|投[标標])|(?:我司|我方|我[是叫]).{0,75}(?:改造[项項]目|[请請][贵貴]司[报報][价價]))/i;

export function historicalBuyerRequest(line: string, topic: string) {
  if (salesOffer.test(line) || solicitsBuyer.test(line) || nonRequest.test(line) ||
      announcement.test(topic + " " + line) || suppressMail(topic, line, true)) return false;
  if (/\b(?:I|we) would like to request (?:a |your )?quotation from you\b|\b(?:please|kindly) offer (?:us|me) (?:a|the|your) price\b|\b(?:could|can|would) you submit (?:a|your) quotation to (?:us|me)\b/i.test(line)) return true;
  if (/\b(?:please|kindly) (?:study|review|check)\b.{0,52}\b(?:and|then) (?:provide|submit|send) (?:us )?(?:your |a )?(?:quote|quotation|technical proposal)\b/i.test(line)) return true;
  const projectRequest = /\b(?:looking to (?:build|establish)|(?:we are|we['’]re|I am|I['’]m) (?:currently )?(?:evaluating|looking (?:for )?.{0,50}supplier|setting up)|we want to start|I want to inquire about|we are going to estimate.{0,40}facilit)/i.test(line);
  return (industrialItem.test(topic + " " + line) || /vehicle industry/i.test(line)) &&
    (buyerProjectIntent.test(line) || projectRequest);
}

function buyerLine(text: string, topic: string) {
  if (
    !text ||
    suppressMail(topic, "", false) ||
    announcement.test(topic) ||
    announcement.test(text) ||
    routingNotice.test(topic + "\n" + text)
  )
    return undefined;
  return text.split(/\n+|(?<=[.!?。！？])\s*/u).find((line) => {
    if (
      !line.trim() ||
      nonRequest.test(line) ||
      salesOffer.test(line) ||
      solicitsBuyer.test(line) ||
      suppressMail("", line, true)
    )
      return false;
    // A bare reference to somebody else's RFQ never establishes which way the request went.
    return (
      historicalBuyerRequest(line, topic) ||
      explicitRequest.test(line) ||
      (buyerRequest(line) && !/^.*\bRFQ\b/i.test(line)) ||
      /^(?:please find (?:attached|enclosed) (?:our |the )?)?(?:RFQ|request for quotation)\s+(?:for|regarding)\s+\S/i.test(
        line,
      ) ||
      refineWeakMail("", line, false)?.type === "inquiry"
    );
  });
}

const genericTopic =
  /^(?:rfq|re|hello|询价|询盘|报价|enquiry|inquiry|quote|quotation|request for (?:a )?quotation|no subject)$/i;

function projectTopic(s: Signal) {
  const t = s.quotedTopic || s.thread;
  return t && t !== s.key && !genericTopic.test(t) ? t : "";
}

function contextInquiry(p: Occurrence) {
  const a = p.piece.author;
  if (!a || a.author !== p.peer) return null;
  const line = p.piece.buyerRequest || buyerLine(a.text, p.piece.topic ?? "");
  if (!line) return null;
  if (
    p.piece.topic === undefined &&
    !/\b(?:I|we|our (?:client|customer))\s+(?:want|need|would like|are looking|wish|request)|(?:我方|我司|我们).{0,8}(?:采购|需要|询价)/i.test(
      a.text,
    )
  )
    return null;
  // Older captured Cc/form evidence can prove a request, never a salesperson's assignment.
  const facts = factsFor(p.peer, null, "", line, true, new Set(), a.occurrence === "表单填报人", true);
  if (!facts) return null;
  return {
    peer: p.peer,
    key: p.key,
    thread: p.key,
    lane: "",
    mid: a.mid,
    parent: "",
    proof: p.piece.proof,
    kind: a.occurrence === "转发原发件人" ? "forward" : "public",
    facts,
  } satisfies Signal;
}

export function intakeSignals(packets: Occurrence[], registered: Set<string>) {
  const events = new Map<string, { s: Signal; text: string; human: boolean; seller: boolean; request: boolean }>();
  for (const p of packets) {
    const s = p.piece.signal ?? contextInquiry(p);
    if (!s || s.kind === "receipt") continue;
    const text = s.kind === "out" ? (p.piece.outgoing ?? "") : p.piece.author?.text || s.facts.authoredExcerpt;
    const k = JSON.stringify([s.peer, s.key, s.kind, s.lane]),
      prev = events.get(k);
    if (prev) {
      if (!prev.s.parent && s.parent) prev.s.parent = s.parent;
      for (const r of s.proof.refs)
        if (!prev.s.proof.refs.some((v) => v.id === r.id && v.source === r.source && v.box === r.box))
          prev.s.proof.refs.push(r);
      prev.human ||= p.piece.humanHandoff === true;
      prev.request ||= !!p.piece.buyerRequest;
    } else
      events.set(k, {
        s: { ...s, proof: { ...s.proof, refs: [...s.proof.refs] } },
        text,
        human: p.piece.humanHandoff === true,
        request: !!p.piece.buyerRequest,
        seller: p.piece.author?.supplier === true,
      });
  }
  const admissions: Admission[] = [],
    related: Signal[] = [],
    candidates: Signal[] = [];
  const threads = new Set<string>(),
    ids = new Set<string>();
  const threadKey = (s: Signal) => JSON.stringify([s.peer, projectTopic(s)]);
  const msgKey = (s: Signal, id: string) => JSON.stringify([s.peer, id]);
  const projectIncoming: { s: Signal; customerText: boolean }[] = [],
    projectOut = new Map<string, Signal[]>();
  for (const { s, text, human, seller, request } of events.values()) {
    const incoming = s.kind !== "out",
      authored = incoming && !!text;
    const inquiry = authored && (request || !!buyerLine(text, projectTopic(s)));
    const notice =
      announcement.test(s.thread + "\n" + text) ||
      routingNotice.test(s.thread + "\n" + text) ||
      (incoming && salesOffer.test(text) && !inquiry) ||
      (suppressMail(s.thread, text, incoming) && !inquiry);
    const handoff = s.kind === "forward" && human && !notice;
    const project =
      s.kind !== "forward" &&
      !notice &&
      (!!s.facts.act ||
        (authored && priorProject.test(text)) ||
        (authored &&
          registered.has(s.peer) &&
          s.facts.substantial &&
          /\b(?:your (?:quotation|technical proposal|revised drawings)|our purchase order)\b|贵司.{0,8}(?:报价单|技术方案)|我方采购订单/i.test(
            text,
          )));
    if (handoff || inquiry || project) {
      admissions.push({ signal: s, inquiry, reason: handoff ? "人工转交" : inquiry ? "客户询盘" : "已有项目往来" });
      if (projectTopic(s)) threads.add(threadKey(s));
      if (s.mid) ids.add(msgKey(s, s.mid));
      if (s.parent) ids.add(msgKey(s, s.parent));
      // A forwarded buyer request qualifies independently of who (or what) forwarded it.
      if (s.kind !== "forward" || handoff) related.push(s);
    } else if (s.kind !== "forward" && !notice && (text.trim() || s.facts.substantial || s.parent)) {
      candidates.push(s);
      if (s.facts.substantial && s.facts.business && projectTopic(s) && projectEvidence.test(s.thread)) {
        const k = JSON.stringify([s.peer, s.lane, projectTopic(s)]);
        if (s.kind === "out") {
          const group = projectOut.get(k) ?? [];
          group.push(s);
          projectOut.set(k, group);
        }
        if (s.kind === "in" && text && !seller) projectIncoming.push({ s, customerText: projectExchange.test(text) });
      }
    }
  }
  // Established customers can continue a project under another subject. Require both
  // participants' dated original messages on that specific project, not just a known domain.
  const admittedPeers = new Set(admissions.map((a) => a.signal.peer));
  for (const { s, customerText } of projectIncoming) {
    if (!admittedPeers.has(s.peer) && !registered.has(s.peer) && !customerText) continue;
    const pair = projectOut
      .get(JSON.stringify([s.peer, s.lane, projectTopic(s)]))
      ?.find((out) => sameConversation(s, out));
    if (!pair) continue;
    admissions.push({ signal: s, inquiry: false, reason: "已有项目往来" });
    admittedPeers.add(s.peer);
    threads.add(threadKey(s));
    if (s.mid) ids.add(msgKey(s, s.mid));
    if (pair.mid) ids.add(msgKey(s, pair.mid));
  }
  for (const s of candidates.sort((a, b) => a.proof.at.localeCompare(b.proof.at))) {
    if (
      (s.mid && ids.has(msgKey(s, s.mid))) ||
      (s.parent && ids.has(msgKey(s, s.parent))) ||
      (projectTopic(s) && threads.has(threadKey(s)))
    ) {
      related.push(s);
      if (s.mid) ids.add(msgKey(s, s.mid));
      if (projectTopic(s)) threads.add(threadKey(s));
    }
  }
  admissions.sort((a, b) => a.signal.proof.at.localeCompare(b.signal.proof.at));
  related.sort((a, b) => a.proof.at.localeCompare(b.proof.at));
  const channelProofs = [
    ...projectIncoming.filter((e) => e.customerText).map((e) => e.s),
    ...Array.from(projectOut.values()).flat(),
  ].filter((s) => admittedPeers.has(s.peer));
  return { admissions, related, channelProofs };
}

export function leadDetails(admissions: Admission[], related: Signal[], now: number) {
  const first = admissions[0];
  if (!first) return null;
  const needs = admissions.filter((a) => a.inquiry);
  const latest = needs.at(-1)?.signal ?? admissions.at(-1)!.signal;
  const words = latest.facts.authoredExcerpt || latest.facts.summary;
  const project = displayText(projectTopic(latest), 100);
  const product = project + " " + words + " " + latest.facts.equipment;
  const needType = /\b(?:CKD|SKD|turnkey|whole plant|complete (?:plant|factory))\b|整厂|整车工厂/i.test(product)
    ? "整厂 / CKD"
    : /焊装|焊接|\bweld(?:ing)?\b/i.test(product)
      ? "焊装"
      : /总装|装配|\bassembly\b/i.test(product)
        ? "装配"
        : latest.facts.equipment
          ? "其他设备"
          : "待核实";
  const rank = rankFirst(
    new Date(latest.proof.at),
    purchaseSignals("", words),
    new Set(needs.map((a) => a.signal.key)).size,
    new Date(now),
  );
  const real = related.filter((s) => s.kind !== "forward");
  return {
    reason: first.reason,
    proof: first.signal.proof,
    first: real[0]?.proof ?? null,
    project,
    needType,
    priority: needs.length ? ["高", "中", "低"][rank.tier - 1] : "待核实",
    priorityBasis: needs.length ? rank.reason + "，结合询盘日期" : "仅有交接或项目往来依据",
  };
}

export function copyKey(m: Original, sender: string, body: string, to: string[]) {
  const mid = m.mid?.trim();
  // Generated IDs encode a mailbox or folder UID. Use the content and actual envelope for those copies.
  return digest(
    JSON.stringify([
      sender,
      mid && !mid.startsWith("generated-")
        ? mid
        : [m.subject?.trim(), +m.at, [...to].sort(), digest(body.replace(/\s+/g, " ").trim())],
    ]),
  );
}

export const groupBucket = (peer: string) => businessDomain(peer) ?? "peer-" + digest(peer);

const limited = (v: string, n: number) => displayText(v, n);
export const buyerExcerptLimits = { lines: 28, lineLength: 180, length: 850 } as const;

export function extractPieces(
  m: Original,
  src: MailSource,
  box: ReviewBox,
  channels: Channels,
  own: ReturnType<typeof ownerIdentity>,
  verifiedCopyMid?: string,
) {
  const rec = envelope(m, src),
    raw = plainMail(m),
    sender = emailAddress(m.sender),
    key = copyKey(verifiedCopyMid ? { ...m, mid: verifiedCopyMid } : m, sender, raw, rec.to);
  const proof: Proof = { at: m.at.toISOString(), refs: [{ source: src, id: m.id, box: box.id }] };
  const pieces: { peer: string; kind: string; lane: string; piece: Piece }[] = [];
  if (m.kind === "sent" && sender !== box.email) return { key, pieces };
  if (
    automaticPeer(sender) &&
    !own.address(sender) &&
    m.kind !== "sent" &&
    (rec.to.includes(box.email) ||
      rec.cc.includes(box.email) ||
      (m.kind === "inbox" && !rec.to.length && !rec.cc.length)) &&
    routingNotice.test((m.subject ?? "") + "\n" + originalParts(raw).content)
  ) {
    const reported = emailAddress(labelledCustomer(originalParts(raw).content));
    const peer =
      reported && !channels.internal(reported) && !own.address(reported) && !automaticPeer(reported)
        ? reported
        : sender;
    pieces.push({
      peer,
      lane: box.email,
      kind: "context",
      piece: { signal: null, author: null, proof, label: "平台分配通知", topic: limited(m.subject ?? "", 120) },
    });
    return { key, pieces };
  }
  const author = attributedOriginal(m, src, box, channels, own);
  // Keep the attributed request before the reading excerpt is shortened. Website
  // visitors sometimes describe an industrial project entirely through form fields.
  const topic = m.subject ?? "";
  let request = author && buyerLine(author.text, topic);
  if (!request && author?.occurrence === "表单填报人" && !author.supplier &&
      sender === "inquiry@send.primary.example.invalid" && /^New EXAMPLE inquiry from /i.test(topic)) {
    const [description, details] = author.text.split(/\n\s*Project context:\s*\n/i);
    if (details && description.trim() && !salesOffer.test(description) && !nonRequest.test(description) &&
        !suppressMail(topic, description, true) && !announcement.test(description) &&
        /\b(?:assembly|production|welding|CKD|SKD|testing|ch[aâ]ssis|montage)\b|生产线|焊装|装配/i.test(description) &&
        /^Vehicle type:\s*\S/im.test(details) &&
        (/^Target capacity:\s*[^\n]*\d/im.test(details) || /^Process scope:\s*\S/im.test(details))) {
      request = description.trim().split("\n")[0];
    }
  }
  const ch = { ...channels, internal: (e: string) => own.address(e) || channels.internal(e) };
  const publicOut = sender === box.email && m.kind !== "inbox" && channels.publicBoxes.has(sender);
  const salesTo = rec.to.filter((e) => channels.lanes.has(e));
  const human = channels.publicBoxes.has(sender) && salesTo.length > 0 && explicitHandoff(raw, m.subject ?? "");
  const found = signals(
    {
      key,
      mid: m.mid || "",
      sender,
      name: m.name ?? null,
      subject: m.subject ?? "",
      body: own.address(sender) || legacyMailRelay(sender) ? raw : beforeIdentityQuote(author ? author.text + "\n" + author.signature : raw),
      to: new Set(rec.to),
      cc: new Set(rec.cc),
      bcc: new Set(rec.bcc),
      parent: rec.parent,
      boxes: new Set([box.email]),
      receivedBoxes: new Set(m.kind === "inbox" ? [box.email] : []),
      kinds: new Set(m.triage ? [m.triage] : []),
      fileIds: new Set(),
      proof,
    },
    publicOut ? { ...ch, lanes: new Set([...ch.lanes, ...ch.publicBoxes]) } : ch,
    [],
  );
  // Save a bounded, scrubbed excerpt and attribution facts. The complete original stays at its original ID.
  const compact = author
    ? {
        ...author,
        proof,
        text: author.text
          .split("\n")
          .slice(0, buyerExcerptLimits.lines)
          .map((l) => limited(l, buyerExcerptLimits.lineLength))
          .join("\n")
          .slice(0, buyerExcerptLimits.length),
        signature: author.signature
          .split("\n")
          .slice(0, 12)
          .map((l) => limited(l, 100))
          .join("\n"),
      }
    : null;
  for (const sig of found) {
    if (sig.kind === "out" && (m.kind === "inbox" || rec.cc.some((e) => !ch.internal(e) && e !== sig.peer))) continue;
    if ((sig.kind === "forward" || sig.kind === "in" || sig.kind === "public") && author?.author !== sig.peer) continue;
    sig.facts = {
      ...sig.facts,
      company: compact?.company ?? null,
      snippet: "",
      authoredExcerpt: limited(sig.facts.authoredExcerpt, 150),
      summary: limited(sig.facts.summary, 170),
    };
    pieces.push({
      peer: sig.peer,
      lane: sig.lane,
      kind: sig.kind,
      piece: {
        signal: sig,
        author: compact?.author === sig.peer ? compact : null,
        proof,
        label: sig.kind,
        ...(sig.kind === "forward" ? { humanHandoff: human && salesTo.includes(sig.lane) } : {}),
        ...(sig.kind === "out" ? { outgoing: limited(originalParts(beforeIdentityQuote(raw)).content, 180) } : {}),
      },
    });
  }
  if (!pieces.length && human && (sender === box.email || salesTo.includes(box.email))) {
    // An operator can also introduce a lead in a new message. Only an explicitly labelled
    // customer address is usable; a signature, Cc or unrelated address cannot supply it.
    const note = originalParts(beforeIdentityQuote(raw)).content;
    const peer = author?.author ?? emailAddress(labelledCustomer(note));
    if (peer && !ch.internal(peer) && !automaticPeer(peer)) {
      const facts = factsFor(peer, null, "", "", false, new Set(), false)!;
      for (const lane of salesTo) {
        const sig: Signal = {
          key,
          peer,
          lane,
          proof,
          mid: m.mid ?? "",
          parent: rec.parent,
          thread: normalizedTopic(m.subject ?? "") || key,
          kind: "forward",
          facts,
        };
        pieces.push({
          peer,
          lane,
          kind: "forward",
          piece: { signal: sig, author: compact, proof, label: "forward", humanHandoff: true },
        });
      }
    }
  }
  // Retain non-inquiry/context messages in the chronology. A Cc or unqualified message cannot establish a takeover.
  if (!pieces.length) {
    const peer =
      author?.author ?? (sender === box.email && m.kind !== "inbox" && rec.to.length === 1 ? rec.to[0] : null);
    if (peer && !ch.internal(peer) && !automaticPeer(peer)) {
      pieces.push({
        peer,
        kind: "context",
        lane: box.email,
        piece: {
          signal: null,
          author: compact,
          proof,
          topic: limited(normalizedTopic(m.subject ?? ""), 120),
          label: sender === box.email ? "我方留存的往来" : "其他来信或抄送",
        },
      });
    }
  }
  if (author && request) {
    for (const record of pieces) {
      if (record.peer === author.author && record.piece.author) record.piece.buyerRequest = limited(request, 180);
    }
  }
  return { key, pieces };
}

export function sameConversation(a: Signal, b: Signal) {
  return (
    a.peer === b.peer &&
    a.lane === b.lane &&
    a.proof.at !== b.proof.at &&
    ((!!a.mid && a.mid === b.parent && a.proof.at < b.proof.at) ||
      (!!b.mid && b.mid === a.parent && b.proof.at < a.proof.at) ||
      (a.thread === b.thread &&
        a.thread !== a.key &&
        b.thread !== b.key &&
        !/^(?:rfq|re|hello|询价|询盘|报价|enquiry|inquiry|quote|quotation|request for (?:a )?quotation|no subject)$/i.test(
          a.thread,
        )))
  );
}

export function buildMailRuleReviewData(input: MailInsightInput, userId: bigint, messageId: bigint) {
  // Receipt guidance belongs only to the saved review. The intake code also
  // uses analyzeMailRuleReview as an admission gate for first-contact events.
  const notice=noticeGuidance(input);
  const result:MailRuleReviewResult=notice?{
    reviewLevel:"normal",priority:notice.inspect?"medium":"low",category:notice.category,
    summary:truncateText(input.subject?.trim()||notice.category),reason:notice.reason,
    suggestedAction:notice.action,needsReply:false,isImportant:false,hasLeadValue:false,hitRules:[notice.rule],
  }:analyzeMailRuleReview(input);
  return {
    userId,
    messageId,
    reviewLevel: result.reviewLevel,
    priority: result.priority,
    category: result.category,
    needsReply: result.needsReply ? 1 : 0,
    isImportant: result.isImportant ? 1 : 0,
    canTriggerAi: 0,
    hasLeadValue: result.hasLeadValue ? 1 : 0,
    hitRules: result.hitRules,
    summary: result.summary,
    reason: result.reason,
    suggestedAction: result.suggestedAction,
    reviewedAt: new Date(),
  };
}
