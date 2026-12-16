import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { localFolder, openReviewDatabase, select } from "./store";
import { readAiDecisions, type AiDecision } from "./inquiry-ai-store";
import type { InquiryChannel } from "./inquiry-channel";
import { isPlatformPeer, verifiedPlatformDecisions } from "./platform-mail";
import type { PlatformEvent } from "./platform-event";
import { receiptGroups, type ReceiptProof } from "./platform-receipt";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[1-9]\d*$/);
const note = z.string().trim().min(1).max(240);
const mailRule = z.object({
  owner: id, mkey: hash, seal: hash, action: z.enum(["include", "exclude"]), note,
});
const ledger = z.object({
  version: z.literal(1), mail: z.array(mailRule), excludedLeads: z.array(z.object({ seal: hash, note })),
});
type MailRule = z.infer<typeof mailRule>;
type Ledger = z.infer<typeof ledger>;

export const inquiryReviewFile = () => join(localFolder(), "operations", "reviewed-inquiries.json");
const fingerprint = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const mailReviewSeal = (mkey: string, peer: string, authoredText: string) =>
  fingerprint([mkey, peer, authoredText]);
export const leadReviewSeal = (lead: {
  id: bigint; userId: bigint; leadNo: string; email: string | null; remark: string | null;
}) => fingerprint([String(lead.userId), String(lead.id), lead.leadNo, lead.email ?? "", lead.remark ?? ""]);

async function readLedger(): Promise<Ledger | null> {
  const path = inquiryReviewFile();
  const st = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!st) return null;
  if (!st.isFile() || st.mode & 0o077) throw Error("询盘核对记录需要私有文件权限");
  return ledger.parse(JSON.parse(await readFile(path, "utf8")));
}

export async function readManualReviews(owner: bigint | string) {
  const mail = new Map<string, MailRule>();
  const excludedLeads = new Set<string>();
  const data = await readLedger();
  if (data) {
    for (const rule of data.mail) {
      if (rule.owner !== String(owner)) continue;
      if (mail.has(rule.seal)) throw Error("重复的询盘核对记录");
      mail.set(rule.seal, rule);
    }
    for (const rule of data.excludedLeads) excludedLeads.add(rule.seal);
  }
  return { mail, excludedLeads };
}

export async function readMailReviewKeys(owner?: bigint) {
  const ledger = await readLedger();
  return (ledger?.mail ?? []).filter(rule => owner === undefined || rule.owner === String(owner))
    .map(({ owner, seal, mkey, action }) => ({ owner, seal, mkey, action }));
}

// Priority: manual review > AI verdict > keyword rule. AI never overrides a manual seal.
export function mergeReviews(manual: Map<string, MailRule>, decisions: AiDecision[]) {
  const ai = new Map<string, AiDecision>();
  for (const d of decisions) if (!manual.has(d.seal)) ai.set(d.seal, d);
  const includedKeys = [
    ...new Set([
      ...[...manual.values()].filter((r) => r.action === "include").map((r) => r.mkey),
      ...[...ai.values()].filter((d) => d.verdict === "inquiry").map((d) => d.mkey),
    ]),
  ];
  const uncertain = [...ai.values()].filter((d) => d.verdict === "uncertain");
  return { ai, includedKeys, uncertain };
}

type ReviewView = "all" | "inquiries" | "followups";

export function decisionsForView(mail: Map<string, MailRule>, decisions: AiDecision[], view: ReviewView, uncertainChannel?: InquiryChannel) {
  if (view === "all") return decisions;
  return decisions.filter(d => {
    const manual = mail.get(d.seal);
    if (manual) return manual.action === "include";
    return d.verdict === "inquiry" || (view === "followups" && d.verdict === "uncertain" &&
      (!uncertainChannel || isPlatformPeer(d.peer) === (uncertainChannel === "platform")));
  });
}

type PlatformConflict = { primary:AiDecision; twin:AiDecision; others:AiDecision[]; at:string; manual:boolean; hint?:string };
type VerifiedRow = {decision:AiDecision; pairedWith?:string; businessReceivedAt?:string; event?:PlatformEvent|null; hint?:string; proof?:ReceiptProof};

// First verify aliases within the binding. Cross-mailbox proofs may only join
// the resulting units. A manual seal remains attached to its exact original.
export function reconcilePlatform<T extends VerifiedRow>(rows:T[], mail:Map<string,MailRule>, conflicts:PlatformConflict[]=[]){
  const local = Map.groupBy(rows,row=>{
    const d=row.decision;
    return [d.accountId,d.peer,d.occurredAt,row.pairedWith??(d.src+"/"+d.sourceId)].join("|");
  });
  const units=[...local.values()].flatMap(group=>{
    const first=group.find(row=>!row.pairedWith);
    const twin=group.find(row=>row.pairedWith);
    if (group.length===2 && first && twin) return [[first,twin]];
    return group.map(row=>[row]);
  });
  const groups=receiptGroups(units,unit=>unit[0].proof,unit=>unit[0].decision.accountId);
  return groups.flatMap((units):(T & {related?:AiDecision[]})[]=>{
    const group=units.flat();
    const canonical=group[0];
    const at=group.flatMap(row=>row.businessReceivedAt?[row.businessReceivedAt]:[]).sort()[0];
    const reviewed=group.filter(row=>mail.has(row.decision.seal));
    const selected=reviewed[0]??canonical;
    const present=(decision:AiDecision)=>{
      if (units.length===1) return decision===selected.decision ? selected : {...selected,decision};
      return {...selected,decision,businessReceivedAt:at,related:group.filter(row=>row!==selected).map(row=>row.decision)};
    };
    const manual=reviewed.length>0;
    const actions=new Set(reviewed.map(row=>mail.get(row.decision.seal)!.action));
    if (actions.size===1) return [present(selected.decision)];
    const sameEvent=group.every(row=>row.event?.kind===canonical.event?.kind && row.event?.orderId===canonical.event?.orderId);
    if (!manual && sameEvent) {
      if (canonical.event) return [present({...canonical.decision,verdict:"not_inquiry",
        reason:canonical.event.label+"。"+canonical.event.next})];
      if (group.every(row=>row.decision.verdict===canonical.decision.verdict)) return [present(canonical.decision)];
    }
    const hint=!sameEvent ? "各副本识别出的平台业务类型或订单编号不同，请分别核对。" :
      group.every(row=>row.hint===canonical.hint) ? canonical.hint : undefined;
    const [primary,twin,...others]=group.map(row=>row.decision);
    conflicts.push({primary,twin,others,manual,hint,at:at??primary.occurredAt});
    if (manual) return [];
    return [present({...primary,verdict:"uncertain",reason:(hint??"同一平台通知的分析结果不一致。")+
      "请核对收件原件 "+group.map(row=>"#"+row.decision.sourceId).join("、")+"。"})];
  });
}

export async function readInquiryReviews(owner: bigint, view: ReviewView = "all", uncertainChannel?: InquiryChannel) {
  const { mail, excludedLeads } = await readManualReviews(owner);
  const decisions = await readAiDecisions(owner, undefined, view === "all" ? undefined : {
    includeUncertain: view === "followups",
    includeLegacy:true,
    included: [...mail.values()].filter(r => r.action === "include").map(r => r.seal),
  });
  const needed = decisionsForView(mail, decisions, view, uncertainChannel);
  const originals = await verifiedPlatformDecisions(owner, decisions);
  const conflicts:PlatformConflict[]=[];
  const resolved = reconcilePlatform(originals,mail,conflicts);
  const selected = new Set(decisionsForView(mail,resolved.map(row=>row.decision),view,uncertainChannel));
  const platform = resolved.filter(row=>selected.has(row.decision));
  const visible = [...needed.filter(d => !isPlatformPeer(d.peer)), ...platform.map(p => p.decision)];
  return { mail, excludedLeads, platform, conflicts, ...mergeReviews(mail, visible) };
}
export type InquiryReviews = Awaited<ReturnType<typeof readInquiryReviews>>;

export class InquiryReviewConflict extends Error {}

// A seal can be reviewed once. Serialised with a MySQL advisory lock and
// written atomically so the private ledger is never half-written.
export async function recordMailReview(rule: MailRule) {
  const value = mailRule.parse(rule);
  const sql = await openReviewDatabase();
  const lock = "crm_inquiry_review_" + fingerprint([localFolder()]).slice(0, 24);
  try {
    const got = await select<{ got: number }>(sql, "SELECT GET_LOCK(?,10) got", [lock]);
    if (Number(got[0]?.got) !== 1) throw new InquiryReviewConflict("核对记录正在保存，请稍后重试");
    try {
      const data: Ledger = (await readLedger()) ?? { version: 1, mail: [], excludedLeads: [] };
      if (data.mail.some(r => r.owner === value.owner && r.seal === value.seal)) {
        throw new InquiryReviewConflict("这封邮件已核对，请刷新后重试");
      }
      data.mail.push(value);
      const path = inquiryReviewFile();
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = join(dirname(path), "." + randomUUID());
      try {
        await writeFile(tmp, JSON.stringify(ledger.parse(data), null, 2), { flag: "wx", mode: 0o600 });
        await rename(tmp, path);
      } finally {
        await unlink(tmp).catch(() => {});
      }
    } finally {
      await sql.query("SELECT RELEASE_LOCK(?)", [lock]);
    }
  } finally {
    await sql.end();
  }
}
