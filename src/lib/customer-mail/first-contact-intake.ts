import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { salesMailBindings } from "../customers/sales-mail";
import { emailAddress, publicMailboxes, salesChannelPolicy } from "./identity";

type Box = {
  id: bigint;
  userId: bigint;
  email: string;
  archiveGeneration: number;
};
type Event = {
  fingerprint: string;
  type: string;
  peer: string;
  occurredAt: Date;
};
type Original = {
  id: bigint;
  messageId: string;
  fromAddress: string;
  receivedAt: Date;
};
type Candidate = {
  messageId: string;
  event: Event;
  soleRecipient: string | null;
};

function intakeKey(messageId: string, sender: string, peer: string) {
  return (
    "live/" +
    createHash("sha256")
      .update(JSON.stringify([messageId, emailAddress(sender), peer]))
      .digest("hex")
  );
}

// Called only for physically new mail in a normal incremental collection batch.
// The mailbox write lock, immutable event, original and task share one commit.
export async function createFirstContactTasks(
  tx: Prisma.TransactionClient,
  box: Box,
  batch: Candidate[],
  originals: Original[],
) {
  const messages = new Map(originals.map((row) => [row.messageId, row]));
  const candidates = batch.filter(
    ({ event, messageId }) =>
      event.type === "inquiry" &&
      emailAddress(event.peer) &&
      /^<[^<>\s@]+@[^<>\s@]+>$/.test(messageId) &&
      messages.get(messageId)?.receivedAt.valueOf() === +event.occurredAt,
  );
  if (!candidates.length) return;
  const [owner] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM users
    WHERE id=${box.userId} AND role='user' AND status=1 AND deleted_at IS NULL
      AND team_role IN ('owner','admin') FOR UPDATE`;
  if (!owner) return;
  const address = emailAddress(box.email);
  const bindings = await tx.mailAccount.findMany({
    where: { userId: owner.id, status: 1, deletedAt: null },
    select: { email: true },
  });
  const publicBoxes = publicMailboxes();
  if (!bindings.some((binding) => publicBoxes.has(emailAddress(binding.email))))
    return;
  const historical = salesChannelPolicy([]).historical.has(address);
  let salesId: bigint | null = null;
  if (!publicBoxes.has(address) && !historical) {
    const [binding] = await salesMailBindings(tx, box.id);
    if (!binding) return;
    salesId = binding.salespersonId;
  }
  const fingerprints = candidates.map((c) => c.event.fingerprint);
  const events = await tx.inquiryMailEvent.findMany({
    where: {
      userId: owner.id,
      accountId: box.id,
      generation: box.archiveGeneration,
      type: "inquiry",
      fingerprint: { in: fingerprints },
    },
    select: { id: true, fingerprint: true },
  });
  const ids = new Map(events.map((e) => [e.fingerprint, e.id]));
  // The pre-existing cohort used a different group key. Check its actual archived
  // source before admitting a newly delivered mirror of an old assignment.
  const legacy = await tx.$queryRaw<
    { messageId: string; sender: string; peer: string }[]
  >`SELECT a.message_id messageId,a.sender,e.peer
    FROM first_contact_tasks t JOIN inquiry_mail_events e ON e.id=t.anchor_id AND e.user_id=t.source_user_id
    JOIN mail_folder_messages a ON a.id=e.archive_id AND a.account_id=e.account_id AND a.user_id=e.user_id AND a.connection_version=e.generation
    WHERE t.source_user_id=${owner.id} AND t.source_message_id IS NULL AND BINARY a.message_id IN (${Prisma.join(candidates.map((c) => c.messageId))})`;
  const supplements = await tx.$queryRaw<{ messageId: string; sender: string; peer: string }[]>`
    SELECT a.message_id messageId,a.sender,LOWER(TRIM(a.sender)) peer
    FROM first_contact_mail_supplements link JOIN first_contact_tasks t ON t.id=link.task_id
    JOIN mail_folder_messages a ON a.id=link.archive_id AND a.user_id=t.source_user_id AND a.kind='inbox'
    JOIN mail_accounts b ON b.id=a.account_id AND b.user_id=a.user_id AND b.archive_generation=a.connection_version
      AND b.status=1 AND b.deleted_at IS NULL
    WHERE t.source_user_id=${owner.id} AND BINARY a.message_id IN (${Prisma.join(candidates.map((c) => c.messageId))})
    FOR SHARE`;
  const previous = new Set(
    [...legacy, ...supplements].map((row) => intakeKey(row.messageId, row.sender, row.peer)),
  );
  const rows = candidates.flatMap(({ event, messageId, soleRecipient }) => {
    const physical = messages.get(messageId)!;
    const anchorId = ids.get(event.fingerprint);
    if (!anchorId) return [];
    const assigneeId = soleRecipient === address ? salesId : null;
    const groupKey = intakeKey(messageId, physical.fromAddress, event.peer);
    if (previous.has(groupKey)) return [];
    return [
      {
        sourceUserId: owner.id,
        groupKey,
        anchorId,
        sourceMessageId: physical.id,
        peer: event.peer,
        lane: address,
        basis: assigneeId
          ? "本人邮箱绑定"
          : historical
            ? "历史通道待交接"
            : publicBoxes.has(address)
              ? "运营公共收件"
              : "收件人待核实",
        assigneeId,
        assignedAt: assigneeId ? new Date() : null,
      },
    ];
  });
  if (!rows.length) return;
  const inserted = await tx.firstContactTask.createMany({ data: rows, skipDuplicates: true });
  if (inserted.count === rows.length || !publicBoxes.has(address)) return;

  // Another public inbox may have received the same original earlier even
  // though its collection ran later. Only move an untouched public intake.
  const copies = Prisma.join(rows.map(row => Prisma.sql`SELECT ${row.groupKey} groupKey,
    ${row.anchorId} anchorId, ${row.sourceMessageId} originalId`), " UNION ALL ");
  await tx.$executeRaw`
    UPDATE first_contact_tasks t
    JOIN (${copies}) candidate ON BINARY t.group_key=BINARY candidate.groupKey
    JOIN mail_messages m ON m.id=t.source_message_id AND m.user_id=t.source_user_id AND m.deleted_at IS NULL
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.status=1 AND b.deleted_at IS NULL
      AND b.archive_generation=m.source_archive_generation AND LOWER(TRIM(b.email)) IN (${Prisma.join([...publicBoxes])})
    JOIN inquiry_mail_events old ON old.id=t.anchor_id AND old.user_id=m.user_id AND old.account_id=b.id
      AND old.generation=b.archive_generation AND old.type='inquiry' AND old.occurred_at=m.received_at
    JOIN mail_messages earlier ON earlier.id=candidate.originalId AND earlier.user_id=m.user_id
      AND earlier.account_id=${box.id} AND earlier.account_id<>m.account_id AND earlier.deleted_at IS NULL
      AND earlier.source_archive_generation=${box.archiveGeneration} AND earlier.delivery_at<m.delivery_at
      AND BINARY earlier.message_id=BINARY m.message_id AND BINARY earlier.from_address=BINARY m.from_address
      AND earlier.received_at=m.received_at AND earlier.is_thread_reply=FALSE AND m.is_thread_reply=FALSE
      AND BINARY earlier.subject=BINARY m.subject AND BINARY earlier.text_content=BINARY m.text_content
      AND (BINARY earlier.html_content <=> BINARY m.html_content)
      AND (earlier.to_address <=> m.to_address) AND (earlier.cc_address <=> m.cc_address)
    JOIN inquiry_mail_events ev ON ev.id=candidate.anchorId AND ev.user_id=earlier.user_id AND ev.account_id=earlier.account_id
      AND ev.generation=earlier.source_archive_generation AND ev.type='inquiry' AND ev.fingerprint=old.fingerprint
      AND ev.archive_id IS NULL AND old.archive_id IS NULL AND BINARY ev.peer=BINARY t.peer
    SET t.anchor_id=candidate.anchorId, t.source_message_id=candidate.originalId, t.lane=${address}
    WHERE t.source_user_id=${owner.id} AND t.basis='运营公共收件' AND t.assignee_id IS NULL AND t.assigned_at IS NULL
      AND t.accepted_at IS NULL AND t.contacted_at IS NULL AND t.done_at IS NULL AND t.website_lead_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM sales_matters sm WHERE sm.legacy_task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM operator_forward_receipts f WHERE f.task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM first_contact_mail_supplements s WHERE s.task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM first_contact_customer_deadlines d WHERE d.task_id=t.id)`;
}
