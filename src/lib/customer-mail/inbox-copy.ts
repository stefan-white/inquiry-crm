import type { Connection, RowDataPacket } from "mysql2/promise";

// Only two legacy envelope formats have been observed with a second rendering.
// Never normalize a standard Internet Message-ID or infer identity from a subject.
const legacy = /^<([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-0|[0-9]{19})>$/;
type Candidate = {id: string; box: string; uid?: number; mid?: string; state: string};
type Proof = {
  id: string; mid: string; other: string; archive: string; validity: string;
  leftTo: unknown; leftCc: unknown; rightTo: unknown; rightCc: unknown; recipients: unknown;
  exactHtml: number | string; bindingDigest: string | null; damaged: string | null; intact: string | null;
  fallbackDigest: string | null; sender: string; subject: string; occurredAt: Date;
  mailbox: string; owner: string; host: string; port: number;
};

export function replacementOnly(damaged: string, intact: string) {
  const index = damaged.indexOf("\uFFFD");
  return index >= 0 && !intact.includes("\uFFFD") && /^\p{Script=Han}$/u.test(intact[index] ?? "") &&
    damaged.replace(/\uFFFD{2,3}/u, intact[index]) === intact;
}

function decoded(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function addresses(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const list: string[] = [];
  for (const item of value) {
    if (!item || typeof item.address !== "string" || !/^[^\s<>@]+@[^\s<>@]+$/.test(item.address)) return null;
    list.push(item.address.toLowerCase());
  }
  return list.sort();
}

export function sameRecipients(proof: Pick<Proof,"leftTo"|"leftCc"|"rightTo"|"rightCc"|"recipients">) {
  const stored = decoded(proof.recipients) as {to?: unknown; cc?: unknown; bcc?: unknown} | null;
  if (!stored || (stored.bcc !== undefined && addresses(stored.bcc)?.length !== 0)) return false;
  const to = addresses(decoded(proof.leftTo)), cc = addresses(decoded(proof.leftCc));
  if (!to?.length || !cc) return false;
  return [decoded(proof.rightTo), stored.to].every(list => JSON.stringify(addresses(list)) === JSON.stringify(to)) &&
    [decoded(proof.rightCc), stored.cc].every(list => JSON.stringify(addresses(list)) === JSON.stringify(cc));
}

// Run inside the worker's consistent, read-only transaction. The extra lookup
// touches only candidate pages. Count by binding once per batch, not per row.
export async function inboxCopyCandidates(sql: Connection, rows: Candidate[]) {
  const candidates = rows.filter(r => r.state === "eligible" && r.uid && r.mid && legacy.test(r.mid));
  const result = new Map<string, Proof & {box:string; uid:number}>();
  for (const [box, batch] of Map.groupBy(candidates, r => r.box)) {
    const marks = batch.map(() => "?").join(",");
    const [matches] = await sql.query<(Proof & RowDataPacket)[]>(`
      SELECT CAST(m.id AS CHAR) id, a.message_id mid, CAST(p.id AS CHAR) other,
        CAST(a.id AS CHAR) archive, CAST(a.validity AS CHAR) validity,
        m.to_address leftTo, m.cc_address leftCc, p.to_address rightTo, p.cc_address rightCc, a.recipients,
        BINARY m.html_content=BINARY a.html exactHtml,
        b.email mailbox, CAST(b.user_id AS CHAR) owner, b.imap_host host, b.imap_port port,
        a.sender,a.subject,a.occurred_at occurredAt,
        IF(BINARY m.html_content<>BINARY a.html,m.html_content,NULL) damaged,
        IF(BINARY m.html_content<>BINARY a.html,a.html,NULL) intact,
        IF(BINARY m.html_content<>BINARY a.html,SHA2(a.text,256),NULL) fallbackDigest,
        IF(BINARY m.html_content<>BINARY a.html,SHA2(CAST(JSON_ARRAY(
          'render-v1',b.id,b.user_id,b.email,b.imap_host,b.imap_port,b.imap_secure,b.connection_version,
          b.archive_generation,a.validity,a.uid,m.id,p.id,a.id,a.message_id,a.sender,a.subject,a.occurred_at,
          a.mailbox_at,m.to_address,m.cc_address,p.to_address,p.cc_address,a.recipients,
          SHA2(m.text_content,256),SHA2(m.html_content,256),SHA2(a.text,256),SHA2(a.html,256)
        ) AS BINARY),256),NULL) bindingDigest
      FROM mail_messages m
      JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.status=1
        AND b.deleted_at IS NULL AND b.archive_generation=0 AND b.uid_validity>0
      JOIN (SELECT uid FROM mail_messages WHERE account_id=? AND uid IN (`+marks+`)
        AND deleted_at IS NULL GROUP BY uid HAVING COUNT(*)=2) twins ON twins.uid=m.uid
      JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id
        AND a.connection_version=b.archive_generation AND a.folder_key=SHA2('INBOX',256)
        AND BINARY a.folder='INBOX' AND a.kind='inbox' AND a.uid=m.uid AND a.validity=b.uid_validity
      JOIN mail_messages p ON p.account_id=m.account_id AND p.user_id=m.user_id
        AND p.message_id=SUBSTRING(m.message_id,2,CHAR_LENGTH(m.message_id)-2)
        AND p.uid=m.uid AND p.deleted_at IS NULL AND p.id<>m.id
      WHERE m.account_id=? AND m.id IN (`+marks+`) AND m.deleted_at IS NULL AND m.uid>0
        AND COALESCE(m.source_archive_generation,0)=0 AND COALESCE(p.source_archive_generation,0)=0
        AND BINARY m.message_id=BINARY CONCAT('<',a.message_id,'>') AND BINARY p.message_id=BINARY a.message_id
        AND BINARY m.from_address=BINARY a.sender AND BINARY p.from_address=BINARY a.sender
        AND m.received_at=a.occurred_at AND p.received_at=a.occurred_at
        AND (m.delivery_at<=>a.mailbox_at) AND (p.delivery_at<=>a.mailbox_at)
        AND BINARY m.subject=BINARY a.subject AND BINARY p.subject=BINARY a.subject
        AND LENGTH(TRIM(a.html))>0 AND BINARY p.html_content=BINARY a.html
        AND (BINARY m.html_content=BINARY a.html OR
          (b.imap_secure=1 AND LENGTH(m.text_content)=0 AND LENGTH(TRIM(a.text))>0 AND
           LENGTH(a.html)<=1048576 AND LENGTH(m.html_content) IN (LENGTH(a.html)+3,LENGTH(a.html)+6)
           AND INSTR(m.html_content,'�')>0))
        AND BINARY p.text_content=BINARY a.text
        AND (m.customer_id<=>p.customer_id)
        AND COALESCE(m.attachment_count,0)=0 AND COALESCE(p.attachment_count,0)=0 AND COALESCE(a.attachment_count,0)=0
        AND COALESCE(JSON_LENGTH(m.attachment_details),0)=0 AND COALESCE(JSON_LENGTH(p.attachment_details),0)=0
        AND COALESCE(JSON_LENGTH(a.attachment_details),0)=0
        AND NOT EXISTS (SELECT 1 FROM mail_rule_reviews r WHERE r.message_id=p.id AND r.user_id=p.user_id
          AND JSON_CONTAINS(r.hit_rules,'"manual_spam"')=1)
        AND NOT EXISTS (SELECT 1 FROM mail_rule_reviews r WHERE r.message_id=m.id AND r.user_id=m.user_id
          AND JSON_CONTAINS(r.hit_rules,'"manual_spam"')=1)`,
      [box,...batch.map(r=>r.uid),box,...batch.map(r=>r.id)]);
    const byId = new Map(batch.map(r => [r.id,r]));
    for (const proof of matches) {
      const row = byId.get(proof.id);
      if (row?.mid !== "<"+proof.mid+">" || !sameRecipients(proof)) continue;
      const exactHtml = Number(proof.exactHtml);
      if (exactHtml!==0 && exactHtml!==1) continue;
      if (!exactHtml && (!proof.bindingDigest || !proof.damaged || !proof.intact ||
          !replacementOnly(proof.damaged, proof.intact))) continue;
      result.set(proof.id,{...proof,exactHtml,box,uid:row.uid!});
    }
  }
  return result;
}

export async function inboxCopies(sql: Connection, rows: Candidate[]) {
  const candidates = await inboxCopyCandidates(sql,rows);
  const ids = [...candidates.values()].filter(p=>!p.exactHtml).map(p=>p.id);
  const verified = new Set<string>();
  if (ids.length) {
    const [receipts]=await sql.query<RowDataPacket[]>(`
      SELECT CAST(wrapped_id AS CHAR) id, CAST(original_id AS CHAR) original,
        CAST(archive_id AS CHAR) archive,binding_digest bindingDigest
      FROM inbox_render_evidence WHERE wrapped_id IN (?)
        AND verified_at<=UTC_TIMESTAMP(3) AND source_digest REGEXP '^[0-9a-f]{64}$'`,[ids]);
    for (const row of receipts) {
      const proof=candidates.get(row.id);
      if (proof && proof.other===row.original && proof.archive===row.archive &&
          proof.bindingDigest===row.bindingDigest) verified.add(row.id);
    }
  }
  const result = new Map<string, {mid:string; other:string; archive:string; stamp:string}>();
  for (const p of candidates.values()) {
    if (!p.exactHtml && !verified.has(p.id)) continue;
    const label = p.exactHtml ? "inbox-copy-v1" : "verified-render-v1";
    result.set(p.id,{mid:p.mid,other:p.other,archive:p.archive,
      stamp:JSON.stringify([label,p.uid,p.validity,p.other,p.archive,p.mid,...(p.bindingDigest?[p.bindingDigest]:[])])});
  }
  return result;
}
