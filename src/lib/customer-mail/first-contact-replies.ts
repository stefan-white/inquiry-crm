import { Prisma } from "@/generated/prisma/client";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import { prisma } from "@/lib/prisma";
import { digest } from "./classify";
import { emailAddress, forwarded } from "./identity";

type Anchor = {
  id: bigint;
  peer: string;
  assigneeId: bigint | null;
  messageId: string | null;
  originalSender: string | null;
  receivedAt: Date;
  businessReceivedAt: Date | null;
};

type Reply = { state: "sent"; at: Date; href: string | null } | { state: "untracked" | "not_found" | "failed" };

export async function readVerifiedReplies(viewerId: bigint, anchors: Anchor[], options?: { directOnly: boolean }) {
  const reply = new Map<bigint, Reply>();
  const originals = anchors.flatMap(anchor => {
    const messageId = anchor.messageId?.trim();
    const parent = messageId?.match(/^<([^<>\s]+@[^<>\s]+)>$/)?.[1];
    const peer = emailAddress(anchor.peer);
    return anchor.assigneeId && messageId && parent && peer && peer === emailAddress(anchor.originalSender || "") ?
      [{ ...anchor, owner: anchor.assigneeId, messageId, peer, reference: digest(parent) }] : [];
  });
  if (!originals.length) return reply;
  const people = new Set(originals.map(original => original.owner));
  const lanes = (await salesMailBindings(prisma)).filter(binding => people.has(binding.salespersonId));
  const linked = new Set(lanes.map(lane => lane.salespersonId));
  for (const original of originals)
    reply.set(original.id, { state: linked.has(original.owner) ? "not_found" : "untracked" });
  if (!lanes.length) return reply;

  const input = Prisma.join(originals.map(original => Prisma.sql`
    SELECT ${original.id} task_id,${original.owner} salesperson,${original.reference} parent_key,
      ${original.messageId} message_id,${original.peer} peer,${original.businessReceivedAt ?? original.receivedAt} received_at`), " UNION ALL ");
  const results = await prisma.$queryRaw<{
    taskId: bigint; at: Date; originId: bigint; custodian: bigint; subject: string;
  }[]>`WITH anchors AS (${input}), lanes AS (${bindingRows(lanes)})
    SELECT q.task_id taskId,COALESCE(a.mailbox_at,e.occurred_at) at,a.id originId,a.user_id custodian,a.subject
    FROM anchors q JOIN lanes s ON s.salesperson=q.salesperson
    JOIN mail_accounts b ON b.id=s.account_id AND b.user_id=s.custodian AND b.archive_generation=s.generation
      AND b.deleted_at IS NULL AND b.status=1
    JOIN inquiry_mail_events e ON e.user_id=s.custodian AND e.account_id=b.id AND e.generation=s.generation
      AND e.reply_parent=q.parent_key AND e.type='out' AND BINARY e.peer=BINARY q.peer
    JOIN mail_folder_messages a ON a.id=e.archive_id AND a.account_id=b.id AND a.user_id=b.user_id
      AND a.connection_version=s.generation AND a.kind='sent' AND a.occurred_at=e.occurred_at
      AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(b.email))
      AND BINARY TRIM(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.inReplyTo')))=BINARY q.message_id
    WHERE COALESCE(a.mailbox_at,e.occurred_at)>=q.received_at AND COALESCE(a.mailbox_at,e.occurred_at)<=UTC_TIMESTAMP(3)
    ORDER BY at,(a.user_id=${viewerId}) DESC,a.id`;
  for (const row of results) {
    if (forwarded.test(row.subject) || reply.get(row.taskId)?.state === "sent") continue;
    reply.set(row.taskId, { state: "sent", at: row.at,
      href: row.custodian === viewerId ? `/dashboard/mail/archive?id=${row.originId}` : null });
  }
  if (!options?.directOnly) {
    const { readTaskForwardMail } = await import("./forward-correspondence");
    const forwardedMail = await readTaskForwardMail(viewerId, lanes, originals.map(item => ({
      taskId: item.id, owner: item.owner, peer: item.peer, received: item.businessReceivedAt ?? item.receivedAt,
    })));
    for (const row of forwardedMail) {
      if (row.kind !== "reply") continue;
      const earlier = reply.get(row.taskId);
      if (row.deliveryFailed) {
        if (earlier?.state !== "sent") reply.set(row.taskId, { state: "failed" });
      } else if (earlier?.state !== "sent" || earlier.at > row.at) {
        reply.set(row.taskId, { state: "sent", at: row.at, href: row.href });
      }
    }
  }
  return reply;
}
