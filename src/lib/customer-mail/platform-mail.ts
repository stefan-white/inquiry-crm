import type { Connection } from "mysql2/promise";
import { copyKey, digest } from "./classify";
import { inboxCopies } from "./inbox-copy";
import { emailAddress, envelope, plainMail } from "./identity";
import type { AiDecision } from "./inquiry-ai-store";
import { currentInbox, openReviewDatabase, select, sourceColumns } from "./store";
import type { MailSource, Original } from "./types";
import { platformSources as platforms } from "./inquiry-channel";
import { platformEvent, platformReviewHint } from "./platform-event";
import { receiptProof } from "./platform-receipt";
type Platform = keyof typeof platforms;

export function isPlatformPeer(peer: string): peer is Platform {
  return Object.hasOwn(platforms, peer);
}

export function senderPlatform(sender: string): Platform | null {
  const domain = emailAddress(sender).split("@")[1] || "";
  if (/(^|\.)alibaba\.com$/i.test(domain)) return "platform:alibaba";
  if (/(^|\.)made-in-china\.com$/i.test(domain)) return "platform:made-in-china";
  return null;
}

export function platformTemplate(subject: string) {
  if (/(?:询盘|商机|线索|客户).{0,12}(?:被转移|已分配至|重新分配)|\b(?:lead|inquiry|enquiry|conversation)\s+(?:(?:has been|was|is)\s+)?(?:re[ -]?assign(?:ed|ment)|assigned|transferred)\b/i.test(subject)) return { name: "分配通知", excluded: true };
  if (/^(?:平台账单|账单通知|续费提醒|扣款通知|billing notice\b|your (?:invoice|subscription renewal)\b)/i.test(subject)) return { name: "账单或续费", excluded: true };
  if (/^(?:系统维护|平台活动邀请|运营周报|星级月报|service maintenance|weekly (?:store|performance) report|webinar invitation)/i.test(subject)) return { name: "活动或系统通知", excluded: true };
  if (/新消息|新留言|未读消息|买家.{0,18}(?:消息|留言|咨询)|new (?:message|inquiry|enquiry)|(?:sent|left) you (?:a |an )?(?:new )?(?:message|inquiry)|inquiry from|买家询盘|新的?询盘/i.test(subject)) return { name: "买家消息提醒", excluded: false };
  return { name: "其他待核", excluded: false };
}

export function platformNotice(row: Original & {uid?:number}, src: MailSource) {
  const peer = senderPlatform(row.sender);
  if (!peer) return null;
  const body = plainMail(row), subject = row.subject || "";
  const sender = emailAddress(row.sender);
  const event = platformEvent(sender,subject,body);
  const hint = platformReviewHint(sender,subject,body);
  const summary = /^feedback@(?:email|notice|service)\.alibaba\.com$/.test(sender) &&
    /^You received new messages from buyers yesterday\. Please check your messages\.?$/i.test(subject.trim()) &&
    /sent you messages yesterday/i.test(body.replace(/\s+/g, " "));
  const quota = sender === "alisourcepro@service.alibaba.com" &&
    subject.trim() === "您有即将过期的报价权益，请尽快使用" &&
    /本月还有\d+条报价权益将于\d+小时内过期/.test(body.replace(/\s+/g, ""));
  const template = event ? { name: event.label, excluded: true } : quota ? { name: "报价权益到期", excluded: true } :
    summary ? { name: "昨日消息汇总", excluded: false } : platformTemplate(subject);
  const mkey = copyKey(row, emailAddress(row.sender), body, envelope(row, src).to);
  // One notification keeps the same identity across mailboxes and folders. Buyer names
  // and the platform's shared sender address never group independent requests.
  const seal = digest(JSON.stringify(["platform-notice-v1", peer, mkey, subject, body.replace(/\s+/g, " ").trim()]));
  return {
    src, id: row.id, box: row.box, at: row.at.toISOString(), mid: row.mid, uid: row.uid,
    mkey, seal, peer, source: platforms[peer], domain: emailAddress(row.sender).split("@")[1],
    subject, body, template, summary, quota, event, hint, proof: src==="inbox" ? receiptProof(row,sender) : undefined,
  };
}
type Notice = NonNullable<ReturnType<typeof platformNotice>>;

export async function blockedCopies(sql: Connection, owner: string) {
  // Mail copies share a manual spam mark only for the same owner, exact Message-ID
  // and normalized sender. Read the small mark set once, outside the originals scan.
  const spam = await select<{ mid: string; senderKey: string }>(sql,
    "SELECT i.message_id mid, LOWER(TRIM(i.from_address)) senderKey FROM mail_rule_reviews r " +
    "JOIN mail_messages i ON i.id=r.message_id AND i.user_id=r.user_id " +
    "WHERE r.user_id=? AND i.message_id IS NOT NULL AND JSON_CONTAINS(r.hit_rules,'\"manual_spam\"')=1", [owner]);
  return new Set(spam.map(r => JSON.stringify([r.mid, r.senderKey])));
}

function originalsQuery(src: MailSource, condition: string, window = "") {
  const archive = src === "archive", sender = archive ? "m.sender" : "m.from_address";
  return "SELECT CAST(m.id AS CHAR) id,m.uid,CAST(m.account_id AS CHAR) box,LOWER(TRIM(" + sender + ")) senderKey," +
    (archive ? "NULL cc," : "") + "m.attachment_count attachmentCount," + sourceColumns[src] +
    " FROM " + window + (archive ? "mail_folder_messages" : "mail_messages") + " m " +
    (window ? "ON m.id=receipts.id " : "") + "JOIN mail_accounts b " +
    "ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL WHERE m.user_id=? AND " + condition +
    " AND (" + (archive ? "m.kind IN ('inbox','archive','custom') AND m.connection_version=b.archive_generation" : currentInbox) + ")" +
    " AND (LOWER(" + sender + ") LIKE '%alibaba.com%' OR LOWER(" + sender + ") LIKE '%made-in-china.com%')";
}

// Disjoint receipt ranges keep the day lookup on the narrow indexes. Fetch bodies and
// verify current mailbox generations only for the selected IDs in the same statement.
function receiptWindow(src: MailSource, owner: string, start: Date, end: Date) {
  const clauses = src === "archive" ? [
    "kind='inbox' AND mailbox_at>=? AND mailbox_at<?",
    "kind='inbox' AND mailbox_at IS NULL AND occurred_at>=? AND occurred_at<?",
    "kind IN ('archive','custom') AND occurred_at>=? AND occurred_at<?",
  ] : [
    "delivery_at>=? AND delivery_at<?",
    "delivery_at IS NULL AND received_at>=? AND received_at<?",
  ];
  const table = src === "archive" ? "mail_folder_messages" : "mail_messages";
  const ids = clauses.map(where => "SELECT id FROM " + table + " WHERE user_id=? AND " + where).join(" UNION ALL ");
  return { join: "(" + ids + ") receipts STRAIGHT_JOIN ", args: clauses.flatMap(() => [owner, start, end]) };
}

type PlatformSource = {src:MailSource; id:string; box:string; mid:string; uid?:number};

// Match only already authorized, live originals. A decision keeps its own seal
// and source. An alias never grants access to a missing or out-of-scope row.
async function pairedSources(sql: Connection, sources: PlatformSource[]) {
  const index = new Map(sources.map(n=>[n.src+"/"+n.id,n]));
  const candidates = sources.filter(n=>n.src==="inbox" && n.mid?.startsWith("<") && !n.mid.includes("@"));
  const pairs = new Map<string,string>();
  for (let i=0; i<candidates.length; i+=300) {
    const proofs = await inboxCopies(sql,candidates.slice(i,i+300).map(n=>({...n,state:"eligible"})));
    for (const [id,proof] of proofs) {
      const key="inbox/"+id;
      const original=index.get(key)!;
      for (const alt of ["inbox/"+proof.other,"archive/"+proof.archive]) {
        const other=index.get(alt);
        if (other && other.box===original.box && other.mid===proof.mid) {
          pairs.set(key,alt);
          break;
        }
      }
    }
  }
  return pairs;
}

export async function platformCandidates(sql: Connection, owner: string, since: string, before?: Date) {
  const blocked = await blockedCopies(sql, owner);
  const rows: Notice[] = [];
  for (const src of ["inbox", "archive"] as const) {
    const time = src === "archive" ? "m.occurred_at" : "m.received_at";
    const window = before && receiptWindow(src, owner, new Date(since), before);
    const [originals] = window
      ? await sql.query(originalsQuery(src, "b.status=1", window.join), [...window.args, owner])
      : await sql.query(originalsQuery(src, time + ">=?"), [owner, new Date(since)]);
    for (const row of originals as unknown as (Original & { senderKey: string })[]) {
      if (blocked.has(JSON.stringify([row.mid, row.senderKey]))) continue;
      const notice = platformNotice(row, src);
      if (notice) rows.push(before && row.deliveredAt ? { ...notice, at: row.deliveredAt.toISOString() } : notice);
    }
  }
  // The inbox is authoritative even when its delivery timestamp moved to a different
  // day. Never discard an archive-only notice on the strength of a subject match.
  const mirrors = new Set<string>();
  if (before) {
    const archived = rows.filter(n => n.src === "archive" && n.mid?.trim() && !n.mid.trim().startsWith("generated-"));
    for (let i = 0; i < archived.length; i += 100) {
      const batch = archived.slice(i, i + 100);
      const pairs = batch.map(() => "(?,?)").join(",");
      const matches = await select<Original>(sql, originalsQuery("inbox",
        "b.status=1 AND (m.account_id,m.message_id) IN (" + pairs + ")"),
        [owner, ...batch.flatMap(n => [n.box, n.mid!])]);
      for (const row of matches) {
        const original = platformNotice(row, "inbox");
        if (original) mirrors.add(original.box + "/" + original.mkey);
      }
    }
  }
  rows.sort((a, b) => a.at.localeCompare(b.at) || Number(a.src === "archive") - Number(b.src === "archive") || a.id.localeCompare(b.id, "en", { numeric: true }));
  const unique = new Map<string, Notice>();
  for (const n of rows) {
    if (n.src === "archive" && mirrors.has(n.box + "/" + n.mkey)) continue;
    if (!unique.has(n.mkey)) unique.set(n.mkey, n);
  }
  const notices = [...unique.values()];
  const pairs = await pairedSources(sql,notices);
  const alternates = new Map<string,Notice>();
  for (const n of notices) {
    const other = pairs.get(n.src+"/"+n.id);
    if (other) alternates.set(other,n);
  }
  return notices.filter(n=>!pairs.has(n.src+"/"+n.id)).map(n=>{
    const other = alternates.get(n.src+"/"+n.id);
    const inconsistent = other && (other.event?.kind!==n.event?.kind || other.event?.orderId!==n.event?.orderId);
    return {...n,alternateKey:other?.mkey,alternateSeal:other?.seal,
      event:inconsistent ? null : n.event,template:inconsistent ? {name:"平台通知待核",excluded:false} : n.template};
  });
}

// Cache hashes and derived labels, never the body. Each read verifies the live mailbox binding,
// spam marks and the exact inputs that platformNotice uses to identify an original.
type Identity = Pick<Notice, "mkey" | "seal" | "event" | "hint" | "proof">;
const identities = new Map<string, Identity>();
const maxIdentities = 16000;
const stampSql = "SHA2(JSON_ARRAY(uid,sender,mid,subject,`to`,cc,attachmentCount,at,SHA2(text,256),SHA2(html,256)),256) stamp";

type PlatformIdentity = Pick<AiDecision, "peer" | "src" | "sourceId" | "accountId" | "mkey" | "seal" | "occurredAt">;
export async function verifiedPlatformDecisions<T extends PlatformIdentity>(owner: bigint, decisions: T[]) {
  const platform = decisions.filter(d => isPlatformPeer(d.peer));
  if (!platform.length) return [];
  const sql = await openReviewDatabase();
  try {
    await sql.query("START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT");
    const blocked = await blockedCopies(sql, String(owner));
    const bySource = new Map<string, Pick<Notice, "mkey" | "seal" | "peer" | "at" | "box" | "subject" | "mid" | "source"> & {
      sender: string; businessReceivedAt?: string; uid?:number; event: Notice["event"]; hint?: string; proof: Notice["proof"];
    }>();
    const cold = identities.size === 0;
    for (const src of ["inbox", "archive"] as const) {
      const ids = [...new Set(platform.filter(d => d.src === src).map(d => d.sourceId))];
      const read = async (batch: string[], full: boolean) => {
        const originals = originalsQuery(src, "b.status=1 AND m.id IN (" + batch.map(() => "?").join(",") + ")");
        const columns = full ? "originals.*" : "id,box,uid,sender,senderKey,mid,subject,at,deliveredAt";
        const rows = await select<Original & { stamp: string; senderKey: string; uid:number }>(sql,
          "SELECT " + columns + "," + stampSql + " FROM (" + originals + ") originals", [String(owner), ...batch]);
        const missing: string[] = [];
        for (const row of rows) {
          const peer = senderPlatform(row.sender);
          if (!peer || blocked.has(JSON.stringify([row.mid, row.senderKey]))) continue;
          const key = src + "/" + row.stamp;
          let identity = identities.get(key);
          if (!identity && full) {
            const notice = platformNotice(row, src)!;
            identity = { mkey: notice.mkey, seal: notice.seal, event: notice.event, hint: notice.hint, proof: notice.proof };
            if (identities.size >= maxIdentities) identities.delete(identities.keys().next().value!);
            identities.set(key, identity);
          }
          if (identity) bySource.set(src + "/" + row.id, { ...identity, peer, at: row.at.toISOString(),
            box: row.box, uid:row.uid, subject: row.subject || "", mid: row.mid, source: platforms[peer], sender: row.sender,
            businessReceivedAt: row.deliveredAt instanceof Date && Number.isFinite(+row.deliveredAt) ? row.deliveredAt.toISOString() : undefined });
          else missing.push(row.id);
        }
        return missing;
      };
      for (let i = 0; i < ids.length; i += 200) {
        const missing = await read(ids.slice(i, i + 200), cold);
        if (missing.length) await read(missing, true);
      }
    }
    const verified = platform.flatMap(decision => {
      const n = bySource.get(decision.src + "/" + decision.sourceId);
      if (!n || n.box !== decision.accountId || n.mkey !== decision.mkey || n.seal !== decision.seal || n.peer !== decision.peer || n.at !== decision.occurredAt) return [];
      return [{ decision, subject: n.subject, mid: n.mid, uid:n.uid, source: n.source, sender: n.sender, businessReceivedAt: n.businessReceivedAt, event:n.event, hint:n.hint, proof:n.proof }];
    });
    const pairs = await pairedSources(sql, verified.map(({decision:d,mid,uid})=>({src:d.src,id:d.sourceId,box:d.accountId,mid,uid})));
    return verified.map(row=>({...row,pairedWith:pairs.get(row.decision.src+"/"+row.decision.sourceId)}));
  } finally { await sql.end(); }
}
