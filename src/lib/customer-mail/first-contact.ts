import { prepareAssignment, readAssignment, assignmentAdvice, type AssignmentRow } from "./assignment-review";
import { matchCustomerAddresses } from "../customers/address-book";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "../prisma";
import { getCustomerAccessWhere, type TeamUserContext } from "../team-permissions";
import { automaticPeer, canReceiveSalesHandoff, emailAddress, forwarded } from "./identity";
import { digest } from "./classify";
import { shanghaiDay } from "./inquiry-calendar";
import { currentInbox } from "./store";
import type { Inquiry } from "./daily";
import { PLATFORM_PROMPT_VERSION, PROMPT_VERSION } from "./inquiry-ai-store";
import { readMailReviewKeys } from "./reviewed-inquiries";
import { readVerifiedReplies } from "./first-contact-replies";
import { readInternalHandoffs } from "./task-internal-handoffs";
import { responseTiming, responseWorkCalendar } from "./response-work-calendar";
import { configuredProjectMarkets, suggestFirstContact } from "./assignment-suggestions";
import { readSalesTaskForwards } from "./sales-forwards";
import { copyHref, repeatedRequests, type RequestPair } from "./repeated-requests";

const pageSize = 20;
const validSource = Prisma.sql`(a.id IS NOT NULL OR (m.id IS NOT NULL AND ${Prisma.raw(currentInbox)}))`;
const mailSource = Prisma.sql`FROM first_contact_tasks t
  LEFT JOIN inquiry_mail_events e ON e.id=t.anchor_id AND e.user_id=t.source_user_id AND e.type='inquiry'
    AND BINARY LOWER(TRIM(e.peer))=BINARY LOWER(TRIM(t.peer))
  LEFT JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id AND b.archive_generation=e.generation
    AND b.deleted_at IS NULL AND b.status=1
  LEFT JOIN mail_folder_messages a ON a.id=e.archive_id AND a.account_id=b.id AND a.user_id=b.user_id
    AND a.connection_version=b.archive_generation AND a.occurred_at=e.occurred_at AND a.kind IN ('inbox','archive','custom')
  LEFT JOIN mail_messages m ON m.id=t.source_message_id AND m.account_id=b.id AND m.user_id=b.user_id AND m.received_at=e.occurred_at
`;
const taskSource = Prisma.sql`${mailSource}
  LEFT JOIN leads l ON l.id=t.website_lead_id AND l.user_id=t.source_user_id AND l.source_type='website'
    AND l.deleted_at IS NULL AND (l.receiver_id IS NULL OR l.receiver_id=l.user_id)
  LEFT JOIN website_lead_sources w ON w.lead_id=l.id AND w.owner_id=l.user_id
  LEFT JOIN website_lead_qualifications q ON q.source_id=w.id AND q.version=w.qualification_version`;
const actionableSource = Prisma.sql`(${validSource} OR q.outcome='qualified')`;
const archivedReply = Prisma.sql`(a.reply_header_key IS NOT NULL
  OR COALESCE(NULLIF(TRIM(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.inReplyTo'))),'null'),'')<>''
  OR COALESCE(JSON_LENGTH(JSON_EXTRACT(a.recipients,'$.references')),0)>0
  OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.threadReply'))='true',FALSE))`;
const matterLink = Prisma.sql`LEFT JOIN sales_matters sm ON sm.legacy_task_id=t.id`;
const sameDecisionSource = Prisma.sql`d.user_id=t.source_user_id AND d.account_id=b.id
  AND d.prompt_version IN (${PROMPT_VERSION},${PLATFORM_PROMPT_VERSION})
  AND BINARY LOWER(TRIM(d.peer))=BINARY LOWER(TRIM(t.peer))
  AND ((d.src='archive' AND d.source_id=a.id) OR
    (d.src='inbox' AND d.source_id=m.id AND ${Prisma.raw(currentInbox)}))`;

function matchingReviewKeys(keys: Awaited<ReturnType<typeof readMailReviewKeys>>) {
  return Prisma.sql`JSON_TABLE(${JSON.stringify(keys)}, '$[*]' COLUMNS (
    review_owner BIGINT UNSIGNED PATH '$.owner',
    seal CHAR(64) PATH '$.seal',
    mkey CHAR(64) PATH '$.mkey',
    action VARCHAR(8) PATH '$.action'
  )) r`;
}

// Match the indexed user/seal prefix first. The binary predicates still reject
// case differences and a different physical message from the same user.
const sameReviewKey = Prisma.sql`r.review_owner=d.user_id
  AND d.seal=CONVERT(r.seal USING utf8mb4) COLLATE utf8mb4_unicode_ci
  AND BINARY r.seal=BINARY d.seal AND BINARY r.mkey=BINARY d.mkey`;

async function acceptedMailDisposition(owner?: bigint) {
  const excluded = (await readMailReviewKeys(owner)).filter(rule => rule.action === "exclude");
  if (!excluded.length) return Prisma.sql`TRUE`;
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM inquiry_ai_decisions d
    JOIN ${matchingReviewKeys(excluded)} ON ${sameReviewKey}
    WHERE ${sameDecisionSource})`;
}

export async function excludedForwardMatters(db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma, only?: bigint) {
  const disposition = await acceptedMailDisposition();
  const rows = await db.$queryRaw<{ id: bigint }[]>`SELECT DISTINCT f.matter_id id
    ${mailSource} JOIN operator_forward_receipts f ON f.task_id=t.id
      AND f.matter_id IS NOT NULL AND f.status='assigned_matter'
    WHERE NOT (${disposition}) ${only === undefined ? Prisma.empty : Prisma.sql`AND f.matter_id=${only}`}`;
  return rows.map(row => row.id);
}

export async function readTaskInquiryConflicts(owner: bigint, requested: number, reviewed: boolean) {
  const keys = await readMailReviewKeys(owner);
  const taskFilter = Prisma.sql`WHERE t.source_user_id=${owner} ${reviewed ? Prisma.empty : Prisma.sql`AND t.done_at IS NULL`}`;
  const taskFields = Prisma.sql`t.id taskId,b.id accountId,b.archive_generation generation,t.source_user_id userId,
    BINARY LOWER(TRIM(t.peer)) peer,e.occurred_at at,t.assignee_id seller,t.website_lead_id website`;
  const taskSources = Prisma.sql`WITH task_sources AS (
    SELECT ${taskFields},'archive' source,a.id sourceId,
      CONVERT(a.subject USING utf8mb4) COLLATE utf8mb4_bin subject
    ${mailSource} ${taskFilter} AND a.id IS NOT NULL
    UNION ALL
    SELECT ${taskFields},'inbox' source,m.id sourceId,
      CONVERT(m.subject USING utf8mb4) COLLATE utf8mb4_bin subject
    ${mailSource} ${taskFilter} AND m.id IS NOT NULL AND ${Prisma.raw(currentInbox)}
  )`;
  const source = Prisma.sql`FROM task_sources s JOIN inquiry_ai_decisions d
    ON d.user_id=s.userId AND d.account_id=s.accountId AND d.src=s.source AND d.source_id=s.sourceId
    AND d.prompt_version IN (${PROMPT_VERSION},${PLATFORM_PROMPT_VERSION})
    AND BINARY LOWER(TRIM(d.peer))=s.peer
    LEFT JOIN ${matchingReviewKeys(keys)} ON ${sameReviewKey}
    WHERE d.verdict='not_inquiry' AND ${reviewed ? Prisma.sql`r.action IS NOT NULL` : Prisma.sql`r.action IS NULL`}`;
  const size = 25;
  return prisma.$transaction(async tx => {
    const [count] = await tx.$queryRaw<{ total: bigint }[]>`${taskSources} SELECT COUNT(*) total ${source}`;
    const pages = Math.max(1, Math.ceil(Number(count.total) / size));
    const page = Math.min(requested, pages);
    const rows = await tx.$queryRaw<{
      taskId: bigint;
      accountId: bigint;
      generation: number;
      peer: string;
      assigneeId: bigint | null;
      websiteId: bigint | null;
      sourceId: bigint;
      source: "archive" | "inbox";
      at: Date;
      subject: string | null;
      seal: string;
      mkey: string;
      action: "include" | "exclude" | null;
    }[]>`${taskSources} SELECT s.taskId,s.accountId,s.generation,s.sourceId,d.src source,s.at,s.subject,d.seal,d.mkey,r.action,
      CONVERT(s.peer USING utf8mb4) peer,s.seller assigneeId,s.website websiteId
      ${source} ORDER BY s.at DESC,s.taskId DESC,d.id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`;
    return { page, pages, rows };
  });
}

const salesScope = (context: TeamUserContext) =>
  context.teamRole === "sales" && canReceiveSalesHandoff(context.email)
    ? Prisma.sql`t.assignee_id=${context.userId}`
    : Prisma.sql`FALSE`;
const repeatMatter = Prisma.sql`(SELECT MAX(f.matter_id) FROM operator_forward_receipts f
  WHERE f.task_id=t.id AND f.status='same_matter')`;
export const contactLabels = {
  unassigned: "待指派",
  waiting: "待接手",
  assigned: "待首联",
  due: "到期询盘跟进",
  planned: "未来询盘预约",
  done: "已登记首联",
} as const;
type Status = keyof typeof contactLabels;

export async function assignVerifiedForward(
  tx: Prisma.TransactionClient,
  ownerId: bigint,
  primaryId: bigint,
  inquiry: Pick<Inquiry, "originalMessageId" | "originalSender" | "originalSubject" | "peer" | "kind" | "source" |
    "need" | "title" | "decidedBy" | "repeatOriginal">,
  forwardedAt: Date,
) {
  const { originalMessageId, originalSender, peer } = inquiry;
  if (!originalMessageId || !originalSender) return { status: "original_pending" };
  const disposition = await acceptedMailDisposition(ownerId);
  const tasks = await tx.$queryRaw<{
    id: bigint; assigneeId: bigint | null; doneAt: Date | null;
    firstInbox: boolean | bigint; receivedAt: Date | null;
  }[]>`
    SELECT t.id,t.assignee_id assigneeId,t.done_at doneAt,${businessReceipt} receivedAt,
      (CASE WHEN m.is_thread_reply IS TRUE AND ${Prisma.raw(currentInbox)} THEN FALSE
        WHEN a.id IS NOT NULL THEN a.kind='inbox' AND NOT ${archivedReply}
        ELSE m.id IS NOT NULL AND ${Prisma.raw(currentInbox)} AND m.is_thread_reply=FALSE END) firstInbox ${mailSource}
    WHERE t.source_user_id=${ownerId} AND ${validSource} AND ${disposition} AND e.occurred_at<=${forwardedAt}
      AND BINARY LOWER(TRIM(t.peer))=BINARY LOWER(TRIM(${peer}))
      AND BINARY COALESCE(a.message_id,m.message_id)=BINARY ${originalMessageId}
      AND BINARY LOWER(TRIM(COALESCE(a.sender,m.from_address)))=BINARY LOWER(TRIM(${originalSender}))
    ORDER BY t.id LIMIT 2 FOR UPDATE`;
  if (tasks.length !== 1) return { status: tasks.length ? "task_conflict" : "task_pending" };
  const task = tasks[0];
  const taskId = task.id;
  if (inquiry.repeatOriginal) {
    const pair = (await repeatedRequests(tx,ownerId)).find(row=>row.first.task===taskId);
    if (!pair || pair.first.mid!==originalMessageId || copyHref(pair.copy)!==inquiry.repeatOriginal.href ||
        pair.first.received>forwardedAt) return { status:"original_pending" };
  }
  const customers = (await matchCustomerAddresses(tx, [peer.trim().toLowerCase()], null))
    .filter(customer => customer.visibility !== "test");
  if (customers.length > 1 || customers.some(customer => customer.visibility === "private" && customer.owner !== primaryId))
    return { status: "owner_conflict", taskId };
  if (task.assigneeId === primaryId) {
    const existing = await tx.salesMatter.findUnique({ where: { legacyTaskId: taskId }, select: { id: true, assigneeId: true } });
    return existing?.assigneeId === primaryId ? { status: "same_matter", taskId, matterId: existing.id } : { status: "same_owner", taskId };
  }
  if (task.assigneeId || task.doneAt || await tx.salesMatter.count({ where: { legacyTaskId: taskId } }))
    return { status: "task_conflict", taskId };
  const customer = customers[0];
  const customerId = customer?.visibility === "private" ? customer.id : null;
  const contact = emailAddress(peer);
  const subject = inquiry.originalSubject?.trim() ?? "";
  const eligible = (!customer || customerId !== null) && task.firstInbox && task.receivedAt && task.receivedAt <= forwardedAt &&
    inquiry.kind === "邮件询盘" && inquiry.source === "客户直接来信" &&
    contact && contact === emailAddress(originalSender) && /^<[^<>\s]+@[^<>\s]+>$/.test(originalMessageId) &&
    !forwarded.test(subject) && !/^(?:re|aw|sv|回复|答复)\s*[:：]/i.test(subject) && !!inquiry.need.trim();
  const key = eligible ? digest(JSON.stringify(["operator-forward", originalMessageId, contact])) : null;
  if (key) {
    const existing = await tx.salesMatter.findUnique({
      where: { intakeKey: key }, select: { id: true, customerId: true, assigneeId: true },
    });
    if (existing) return (customerId === null || existing.customerId === customerId) && existing.assigneeId === primaryId
      ? { status: "same_matter", taskId, matterId: existing.id } : { status: "owner_conflict", taskId };
  }
  await tx.firstContactTask.update({
    where: { id: taskId },
    data: { assigneeId: primaryId, assignedBy: ownerId, assignedAt: forwardedAt, basis: "运营邮件转发" },
  });
  if (key && task.receivedAt && !await tx.salesMatter.findFirst({
    where: { OR: [{ contactEmail: contact }, ...(customerId ? [{ customerId }] : [])] }, select: { id: true },
  })) {
    const title = (subject || inquiry.title.trim() || "邮件采购需求").slice(0, 140);
    const basis = inquiry.decidedBy === "ai" ? "AI 邮件归纳" : inquiry.decidedBy === "manual" ? "人工确认询盘" : "邮件规则提取";
    const matter = await tx.salesMatter.create({ data: {
      legacyTaskId: taskId, intakeKey: key, customerId, assigneeId: primaryId, counterparty: customerId ? null : contact,
      title, summary: `${basis}：${inquiry.need.trim()}`.slice(0, 1000), contactEmail: contact, receivedAt: task.receivedAt,
      activities: { create: {
        actorId: ownerId, kind: "assigned", occurredAt: forwardedAt,
        note: customerId ? "运营转发主收件人与既有客户负责人一致，已接续采购事项，等待业务员确认接手。"
          : "根据运营转发登记采购事项，等待业务员接手并核对客户身份。",
      } },
    }, select: { id: true } });
    return { status: "assigned_matter", taskId, matterId: matter.id };
  }
  return { status: "assigned", taskId };
}

export async function readHistoricalContact(context: TeamUserContext, taskId: bigint, tx?: Prisma.TransactionClient) {
  if (context.teamRole !== "sales" || !canReceiveSalesHandoff(context.email)) return null;
  const [record] = await (tx ?? prisma).$queryRaw<{ receivedAt: Date; linkedCustomerId: bigint | null }[]>`
    SELECT COALESCE(l.created_at,e.occurred_at) receivedAt,l.customer_id linkedCustomerId
    ${taskSource} WHERE t.id=${taskId} AND ${salesScope(context)} AND ${actionableSource}
    ${tx ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
  if (!record) return null;
  const task = await (tx ?? prisma).firstContactTask.findUnique({ where: { id: taskId } });
  return task?.doneAt && task.contactedAt && task.contactMethod && task.doneBy && task.note
    ? { ...task, ...record, doneAt: task.doneAt, contactedAt: task.contactedAt, contactMethod: task.contactMethod, doneBy: task.doneBy, note: task.note }
    : null;
}

export async function readMatterEmailAnchors(taskIds: bigint[]) {
  if (!taskIds.length) return [];
  const disposition = await acceptedMailDisposition();
  return prisma.$queryRaw<{
    taskId: bigint; messageId: string | null; sender: string | null; peer: string; receivedAt: Date; businessReceivedAt: Date | null;
  }[]>`SELECT t.id taskId,COALESCE(a.message_id,m.message_id) messageId,
    COALESCE(a.sender,m.from_address) sender,t.peer,
    COALESCE(${businessReceipt},e.occurred_at) receivedAt,${businessReceipt} businessReceivedAt
    ${mailSource} WHERE t.id IN (${Prisma.join(taskIds)}) AND ${validSource} AND ${disposition}`;
}

export async function readMatterProjectOriginals(taskIds: bigint[]) {
  if (!taskIds.length) return [];
  const disposition = await acceptedMailDisposition();
  const originals = await prisma.$queryRaw<{
    taskId: bigint; projectId: bigint; custodian: bigint; archiveId: bigint | null; inboxId: bigint | null;
    accountId: bigint; generation: number; messageId: string | null; peer: string; at: Date;
    subject: string | null; text: string | null; html: string | null; attachments: string | null; isReply: number | bigint;
  }[]>`
    SELECT t.id taskId,sm.project_id projectId,t.source_user_id custodian,a.id archiveId,m.id inboxId,
      b.id accountId,b.archive_generation generation,
      IF(a.id IS NOT NULL,a.message_id,m.message_id) messageId,t.peer,COALESCE(${businessReceipt},e.occurred_at) at,
      IF(a.id IS NOT NULL,a.subject,m.subject) subject,
      IF(a.id IS NOT NULL,a.text,m.text_content) text,
      IF(a.id IS NOT NULL,a.html,m.html_content) html,
      CAST(IF(a.id IS NOT NULL,a.attachment_details,m.attachment_details) AS CHAR) attachments,
      IF(a.id IS NOT NULL,${archivedReply},m.is_thread_reply) isReply
    ${mailSource} JOIN sales_matters sm ON sm.legacy_task_id=t.id AND sm.project_id IS NOT NULL
    WHERE t.id IN (${Prisma.join(taskIds)}) AND ${validSource} AND ${disposition}
      AND BINARY LOWER(TRIM(t.peer))=BINARY LOWER(TRIM(IF(a.id IS NOT NULL,a.sender,m.from_address)))
      AND CHAR_LENGTH(COALESCE(IF(a.id IS NOT NULL,a.text,m.text_content),''))<=12000
      AND CHAR_LENGTH(COALESCE(IF(a.id IS NOT NULL,a.html,m.html_content),''))<=48000`;
  const messageIds = [...new Set(originals.flatMap(row => row.messageId?.trim() ? [row.messageId.trim()] : []))];
  const associations = messageIds.length ? await prisma.$queryRaw<{ messageId: string; projectId: bigint; peer: string }[]>`
    SELECT TRIM(IF(a.id IS NOT NULL,a.message_id,m.message_id)) messageId,sm.project_id projectId,t.peer
    ${mailSource} JOIN sales_matters sm ON sm.legacy_task_id=t.id AND sm.project_id IS NOT NULL
    WHERE ${validSource} AND ${disposition}
      AND BINARY TRIM(IF(a.id IS NOT NULL,a.message_id,m.message_id)) IN (${Prisma.join(messageIds)})
      AND BINARY LOWER(TRIM(t.peer))=BINARY LOWER(TRIM(IF(a.id IS NOT NULL,a.sender,m.from_address)))` : [];
  const associationKey = (messageId: string, peer: string) => JSON.stringify([messageId.trim(), emailAddress(peer)]);
  const associationGroups = Map.groupBy(associations, row => associationKey(row.messageId, row.peer));
  return originals.flatMap(original => !Number(original.isReply) &&
    !/^(?:re|aw|sv|答复|回复)\s*[:：]/i.test(original.subject?.trim() ?? "") && !forwarded.test(original.subject?.trim() ?? "") &&
    (!original.messageId || !associationGroups.get(associationKey(original.messageId, original.peer))?.some(link => link.projectId !== original.projectId))
    ? [{ ...original, attachments: original.attachments ? JSON.parse(original.attachments) as unknown : null }] : []);
}

const businessReceipt = Prisma.sql`CASE WHEN a.mailbox_at IS NOT NULL AND m.delivery_at IS NOT NULL AND ${Prisma.raw(currentInbox)}
  THEN LEAST(a.mailbox_at,m.delivery_at) ELSE COALESCE(a.mailbox_at,CASE WHEN ${Prisma.raw(currentInbox)} THEN m.delivery_at END) END`;

const originalMid = Prisma.sql`BINARY TRIM(COALESCE(a.message_id,m.message_id))`;
const originalSender = Prisma.sql`LOWER(TRIM(COALESCE(a.sender,m.from_address)))`;
const originalBusinessAt = Prisma.sql`COALESCE(${businessReceipt},e.occurred_at)`;

async function supplementBuyerAddresses(db: Prisma.TransactionClient, sender: string) {
  const [match, ...ambiguous] = await matchCustomerAddresses(db, [sender], null);
  if (!match || ambiguous.length || match.visibility !== "private") return [sender];
  const [customer, contacts] = await Promise.all([
    db.customer.findUnique({ where: { id: match.id }, select: { email: true } }),
    db.customerContact.findMany({ where: { customerId: match.id, deletedAt: null }, select: { email: true } }),
  ]);
  const emails = [...new Set([customer?.email, ...contacts.map(contact => contact.email)]
    .map(address => emailAddress(address ?? "")).filter(Boolean))];
  const matches = Map.groupBy(await matchCustomerAddresses(db, emails, null), row => row.email);
  return [...new Set([sender, ...emails.filter(address => {
    const hits = matches.get(address);
    return hits?.length === 1 && hits[0].id === match.id && hits[0].visibility === "private";
  })])];
}

export async function readMailSupplementReview(owner: bigint, archiveId: bigint, db: Prisma.TransactionClient = prisma, target?: bigint) {
  const [source] = await db.$queryRaw<{ sender: string; messageId: string; subject: string; at: Date }[]>`
    SELECT LOWER(TRIM(s.sender)) sender,TRIM(s.message_id) messageId,s.subject,COALESCE(s.mailbox_at,s.occurred_at) at
    FROM mail_folder_messages s JOIN mail_accounts b ON b.id=s.account_id AND b.user_id=s.user_id
      AND b.archive_generation=s.connection_version AND b.status=1 AND b.deleted_at IS NULL
    WHERE s.id=${archiveId} AND s.user_id=${owner} AND s.kind='inbox' AND COALESCE(s.mailbox_at,s.occurred_at)<=UTC_TIMESTAMP(3)
      AND EXISTS (SELECT 1 FROM inquiry_mail_events e WHERE e.archive_id=s.id AND e.user_id=s.user_id
        AND e.account_id=s.account_id AND e.generation=s.connection_version AND e.occurred_at=s.occurred_at
        AND BINARY LOWER(TRIM(e.peer))=BINARY LOWER(TRIM(s.sender)) AND e.type IN ('inquiry','ask','possible','in'))`;
  if (!source || !emailAddress(source.sender) || automaticPeer(source.sender) || forwarded.test(source.subject) ||
    !/^<[^<>\s@]+@[^<>\s@]+>$/.test(source.messageId)) return null;
  const existing = await db.$queryRaw<{ taskId: bigint; confirmedAt: Date | null; evidence: string | null }[]>`
    SELECT link.task_id taskId,link.confirmed_at confirmedAt,link.evidence FROM first_contact_mail_supplements link
    JOIN first_contact_tasks t ON t.id=link.task_id AND t.source_user_id=${owner}
    JOIN mail_folder_messages s ON s.id=link.archive_id AND s.user_id=t.source_user_id AND s.kind='inbox'
    JOIN mail_accounts b ON b.id=s.account_id AND b.user_id=s.user_id
      AND b.archive_generation=s.connection_version AND b.status=1 AND b.deleted_at IS NULL
    WHERE BINARY TRIM(s.message_id)=BINARY ${source.messageId} AND BINARY LOWER(TRIM(s.sender))=BINARY ${source.sender}`;
  if (existing.length > 1) return { state: "conflict" as const };
  if (existing.length) return { state: "linked" as const, ...existing[0] };
  const [anchor] = await db.$queryRaw<{ id: bigint }[]>`SELECT t.id ${mailSource}
    WHERE t.source_user_id=${owner} AND ${validSource}
      AND ${originalMid}=BINARY ${source.messageId} AND BINARY ${originalSender}=BINARY ${source.sender}
    ORDER BY t.id LIMIT 1`;
  if (anchor) return { state: "anchor" as const, taskId: anchor.id };
  const peers = await supplementBuyerAddresses(db, source.sender);
  const candidates = await db.$queryRaw<{ id: bigint; subject: string; at: Date }[]>`
    SELECT t.id,COALESCE(sm.title,a.subject,m.subject,e.subject) subject,${originalBusinessAt} at
    ${mailSource} ${matterLink}
    WHERE t.source_user_id=${owner} AND ${validSource} AND ${await acceptedMailDisposition(owner)}
      AND BINARY ${originalSender} IN (${Prisma.join(peers)})
      AND BINARY ${originalSender}=BINARY LOWER(TRIM(t.peer))
      AND ${originalBusinessAt}<=${source.at} AND ${originalMid}<>BINARY ${source.messageId}
      ${target === undefined ? Prisma.empty : Prisma.sql`AND t.id=${target}`}
    ORDER BY at DESC,t.id DESC LIMIT 100`;
  return { state: "review" as const, candidates: candidates.filter(candidate => !forwarded.test(candidate.subject)) };
}

export async function readFirstContactMailSupplements(scope: { taskIds: bigint[] } | { viewerId: bigint; ownedOnly?: boolean }) {
  if ("taskIds" in scope && !scope.taskIds.length) return [];
  const visible = "taskIds" in scope ? Prisma.sql`t.id IN (${Prisma.join(scope.taskIds)})`
    : scope.ownedOnly ? Prisma.sql`t.source_user_id=${scope.viewerId}`
      : Prisma.sql`(t.source_user_id=${scope.viewerId} OR COALESCE(sm.assignee_id,t.assignee_id)=${scope.viewerId})`;
  const disposition = await acceptedMailDisposition("viewerId" in scope && scope.ownedOnly ? scope.viewerId : undefined);
  return prisma.$queryRaw<{
    taskId: bigint; archiveId: bigint; sourceUserId: bigint; matterId: bigint | null; peer: string; subject: string;
    messageId: string; at: Date; body: string;
  }[]>`SELECT t.id taskId,s.id archiveId,t.source_user_id sourceUserId,sm.id matterId,
      LOWER(TRIM(s.sender)) peer,COALESCE(s.subject,'') subject,TRIM(s.message_id) messageId,
      COALESCE(s.mailbox_at,s.occurred_at) at,COALESCE(LEFT(s.text,12000),'') body
    ${mailSource} ${matterLink}
    JOIN first_contact_mail_supplements link ON link.task_id=t.id
    JOIN mail_folder_messages s ON s.id=link.archive_id AND s.user_id=t.source_user_id AND s.kind='inbox'
    JOIN mail_accounts sb ON sb.id=s.account_id AND sb.user_id=s.user_id
      AND sb.archive_generation=s.connection_version AND sb.status=1 AND sb.deleted_at IS NULL
    WHERE ${visible} AND ${validSource} AND ${disposition}
      AND BINARY TRIM(s.message_id)<>BINARY TRIM(COALESCE(a.message_id,m.message_id))
      AND COALESCE(s.mailbox_at,s.occurred_at)>=COALESCE(${businessReceipt},e.occurred_at)
      AND COALESCE(s.mailbox_at,s.occurred_at)<=UTC_TIMESTAMP(3)
    ORDER BY at,s.id`;
}

export async function readCustomerDeadlines(taskIds: bigint[]) {
  const deadlines = taskIds.length ? await prisma.firstContactCustomerDeadline.findMany({
    where: { taskId: { in: taskIds } },
    select: { id: true, taskId: true, deadlineAt: true, evidence: true },
    orderBy: { id: "desc" }, distinct: ["taskId"],
  }) : [];
  return new Map(deadlines.map(item => [item.taskId, item]));
}

// Only current, verified assignments without a successor matter share a legacy
// task across the daily card, response deadline and first reply.
export async function readForwardCalendarTasks(context: TeamUserContext, ids?: bigint[]) {
  if (ids && !ids.length) return [];
  const manager = context.isCompanyManager;
  const scope = manager ? Prisma.sql`t.source_user_id=${context.userId}` : salesScope(context);
  const disposition = await acceptedMailDisposition(manager ? context.userId : undefined);
  return prisma.$queryRaw<{
    id: bigint; peer: string; assigneeId: bigint; person: string; acceptedAt: Date | null;
    contactedAt: Date | null; doneAt: Date | null; receivedAt: Date; businessReceivedAt: Date | null;
    method: string | null; nextAt: Date | null; nextStep: string | null; followedAt: Date | null;
    messageId: string; originalSender: string; subject: string | null; archived: bigint | null;
    inbox: bigint | null; account: bigint; generation: number;
  }[]>`SELECT t.id,t.peer,t.assignee_id assigneeId,COALESCE(NULLIF(s.nickname,''),s.username) person,
      t.accepted_at acceptedAt,t.contacted_at contactedAt,t.done_at doneAt,e.occurred_at receivedAt,
      t.contact_method method,t.next_at nextAt,t.next_step nextStep,t.followed_at followedAt,
      ${businessReceipt} businessReceivedAt,COALESCE(a.message_id,m.message_id) messageId,
      COALESCE(a.sender,m.from_address) originalSender,
      ${manager ? Prisma.sql`COALESCE(a.subject,m.subject)` : Prisma.sql`NULL`} subject,
      a.id archived,m.id inbox,b.id account,b.archive_generation generation
    ${mailSource}
    JOIN users s ON s.id=t.assignee_id AND s.status=1 AND s.deleted_at IS NULL AND s.team_role='sales'
    WHERE ${scope} AND ${validSource} AND ${disposition}
      ${ids ? Prisma.sql`AND t.id IN (${Prisma.join(ids)})` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM sales_matters sm WHERE sm.legacy_task_id=t.id)
      AND ${repeatMatter} IS NULL
      AND EXISTS (
        SELECT 1 FROM operator_forward_receipts f
        JOIN mail_accounts op ON op.id=f.account_id AND op.user_id=f.user_id AND op.status=1
          AND op.deleted_at IS NULL AND op.archive_generation=f.generation
        JOIN mail_folder_messages sent ON sent.id=f.archive_id AND sent.account_id=op.id
          AND sent.user_id=op.user_id AND sent.connection_version=f.generation AND sent.kind='sent'
          AND BINARY LOWER(TRIM(sent.sender))=BINARY LOWER(TRIM(op.email))
          AND (COALESCE(sent.mailbox_at,sent.occurred_at)=f.occurred_at
            OR (f.status='historical_verified' AND sent.occurred_at=f.occurred_at))
        WHERE f.task_id=t.id AND f.user_id=t.source_user_id AND f.primary_user_id=t.assignee_id
          AND f.status IN ('assigned','same_owner','historical_verified') AND f.matter_id IS NULL)
    ORDER BY t.id`;
}

export async function readCalendarInquiryAnchors(context: TeamUserContext, end: Date) {
  const manager = context.isCompanyManager;
  const scope = manager ? Prisma.sql`t.source_user_id=${context.userId}` : salesScope(context);
  const disposition = await acceptedMailDisposition(manager ? context.userId : undefined);
  const receipt = Prisma.sql`COALESCE(${businessReceipt},e.occurred_at)`;
  const progress = manager
    ? Prisma.sql`COALESCE(sm.assignee_id,t.assignee_id) assigneeId,
      COALESCE(sm.first_contact_at,t.done_at) doneAt,COALESCE(sm.accepted_at,t.accepted_at) acceptedAt`
    : Prisma.sql`t.assignee_id assigneeId,t.done_at doneAt,t.accepted_at acceptedAt`;
  return prisma.$queryRaw<{
    id: bigint;
    anchorId: bigint;
    peer: string;
    at: Date;
    businessReceivedAt: Date | null;
    assigneeId: bigint | null;
    doneAt: Date | null;
    acceptedAt: Date | null;
    messageId: string;
    sender: string;
    subject: string;
  }[]>`SELECT t.id,t.anchor_id anchorId,t.peer,${receipt} at,${businessReceipt} businessReceivedAt,
      ${progress},COALESCE(a.subject,m.subject,'') subject,
      COALESCE(a.message_id,m.message_id) messageId,COALESCE(a.sender,m.from_address) sender
    ${mailSource}
    ${manager ? Prisma.sql`LEFT JOIN sales_matters sm ON sm.id=COALESCE(
      (SELECT id FROM sales_matters WHERE legacy_task_id=t.id),${repeatMatter})` : Prisma.empty}
    WHERE ${scope} AND ${validSource} AND ${disposition}
      AND (e.occurred_at<${end} OR ${receipt}<${end})
    ORDER BY at,t.id`;
}

function contactQueues(context: TeamUserContext, pairs: RequestPair[] = []) {
  const scope = context.isCompanyManager ? Prisma.sql`t.source_user_id=${context.userId}` : salesScope(context);
  const now = new Date();
  const tomorrow = new Date(new Date(shanghaiDay(now) + "T00:00:00+08:00").getTime() + 86400000);
  const conditions = {
    unassigned: Prisma.sql`t.done_at IS NULL AND t.assignee_id IS NULL AND ${repeatMatter} IS NULL
      ${pairs.length ? Prisma.sql`AND t.id NOT IN (${Prisma.join(pairs.map(row=>row.copy.task))})` : Prisma.empty}`,
    waiting: Prisma.sql`sm.id IS NULL AND t.done_at IS NULL AND t.assignee_id IS NOT NULL AND t.accepted_at IS NULL`,
    assigned: Prisma.sql`sm.id IS NULL AND t.done_at IS NULL AND t.accepted_at IS NOT NULL`,
    done: Prisma.sql`t.done_at IS NOT NULL`,
    due: Prisma.sql`sm.id IS NULL AND t.done_at IS NOT NULL AND t.followed_at IS NULL AND t.next_at < ${tomorrow}`,
    planned: Prisma.sql`sm.id IS NULL AND t.done_at IS NOT NULL AND t.followed_at IS NULL AND t.next_at >= ${tomorrow}`,
  };
  return { scope, conditions };
}

export async function readContactCounts(context: TeamUserContext, queues?: ReturnType<typeof contactQueues>,
  reviewed?: Prisma.Sql) {
  const {scope,conditions} = queues ?? contactQueues(context,context.isCompanyManager ? await repeatedRequests(prisma,context.userId) : []);
  const disposition = reviewed ?? await acceptedMailDisposition(context.isCompanyManager ? context.userId : undefined);
  const totals = await prisma.$queryRaw<Record<Status,bigint>[]> `SELECT
      ${Prisma.join(Object.entries(conditions).map(([key, clause]) =>
        Prisma.sql`COUNT(CASE WHEN ${clause} THEN 1 END) AS ${Prisma.raw("`" + key + "`")}`))}
      ${taskSource} ${matterLink} WHERE ${scope} AND ${actionableSource} AND ${disposition}`;
  return Object.fromEntries(Object.entries(totals[0]).map(([key, count]) => [key, Number(count)])) as Record<Status,number>;
}

// Load only the original selected by the task. An archived original always takes precedence.
const reviewFields = Prisma.sql`t.id, t.source_user_id sourceOwner, t.peer, t.basis,
  b.id box, b.archive_generation generation, a.id archived, m.id original, t.website_lead_id websiteId,
  COALESCE(l.created_at,e.occurred_at) receivedAt,
  CASE WHEN l.id IS NOT NULL THEN l.title WHEN a.id IS NOT NULL THEN a.subject ELSE m.subject END subject,
  CASE WHEN l.id IS NOT NULL THEN CONCAT_WS(CHAR(10),l.company_name,l.country,l.interested_product,l.remark)
    WHEN a.id IS NOT NULL THEN a.text ELSE m.text_content END content,
  CASE WHEN l.id IS NOT NULL THEN NULL WHEN a.id IS NOT NULL THEN a.html ELSE m.html_content END html,
  IF(a.id IS NOT NULL,a.sender,m.from_address) sender,
  IF(a.id IS NOT NULL,${archivedReply},m.is_thread_reply) isReply`;

async function assignmentOriginals(context: TeamUserContext, queues: ReturnType<typeof contactQueues>,
  disposition: Prisma.Sql, ids?: bigint[]) {
  if (!context.isCompanyManager || (ids && !ids.length)) return [];
  const rows = await prisma.$queryRaw<AssignmentRow[]>`SELECT ${reviewFields}
    ${taskSource} ${matterLink}
    WHERE ${queues.scope} AND ${queues.conditions.unassigned} AND sm.id IS NULL
      AND ${actionableSource} AND ${disposition}
      ${ids ? Prisma.sql`AND t.id IN (${Prisma.join(ids)})` : Prisma.empty}
    ORDER BY receivedAt DESC,t.id DESC`;
  return rows.map(prepareAssignment);
}

export async function pendingAssignmentOriginals(context: TeamUserContext, ids?: bigint[]) {
  if (!context.isCompanyManager) return [];
  const queues = contactQueues(context, await repeatedRequests(prisma,context.userId));
  return assignmentOriginals(context, queues, await acceptedMailDisposition(context.userId), ids);
}

export async function readFirstContacts(
  context: TeamUserContext,
  requested?: string,
  rawPage?: string,
  rawTask?: string,
) {
  const manager = context.isCompanyManager;
  const statuses: Status[] = manager
    ? ["unassigned", "waiting", "assigned", "due", "planned", "done"]
    : ["waiting", "assigned", "due", "planned", "done"];
  const listStatus = statuses.find((value) => value === requested) ?? statuses[0];
  const pairs = manager ? await repeatedRequests(prisma,context.userId) : [];
  const requestedId = typeof rawTask === "string" && /^[1-9]\d{0,19}$/.test(rawTask)
    && BigInt(rawTask) <= BigInt("18446744073709551615") ? BigInt(rawTask) : null;
  const taskId = pairs.find(pair=>pair.copy.task===requestedId)?.first.task ?? requestedId;
  const { scope, conditions } = contactQueues(context,pairs);
  const disposition = await acceptedMailDisposition(manager ? context.userId : undefined);
  const [counts, users, departures] = await Promise.all([
    readContactCounts(context, { scope, conditions }, disposition),
    manager && listStatus === "unassigned"
      ? prisma.user.findMany({
          where: {
            status: 1,
            deletedAt: null,
            role: "user",
            teamRole: "sales",
          },
          select: { id: true, nickname: true, username: true, email: true },
          orderBy: { id: "asc" },
        })
      : [],
    manager && listStatus === "unassigned" ? prisma.salesDeparture.findMany({
      where: { effectiveAt: { lte: new Date() } }, select: { userId: true },
    }) : [],
  ]);
  const pages = taskId ? 1 : Math.max(1, Math.ceil(counts[listStatus] / pageSize));
  const page = taskId ? 1 : Math.min(
    pages,
    Math.max(1, Number.parseInt(rawPage ?? "", 10) || 1),
  );
  const order =
    listStatus === "done"
      ? Prisma.sql`t.done_at DESC, t.id DESC`
      : listStatus === "due" || listStatus === "planned" ? Prisma.sql`t.next_at,t.id` : Prisma.sql`COALESCE(l.created_at,e.occurred_at) DESC,t.id DESC`;
  const rows = await prisma.$queryRaw<
    {
      id: bigint;
      peer: string;
      lane: string;
      basis: string;
      receivedAt: Date;
      businessReceivedAt: Date | null;
      original: bigint | null;
      archived: bigint | null;
      sourceOwner: bigint;
      messageId: string | null;
      originalSender: string | null;
      box: bigint;
      generation: number;
      assignee: string | null;
      assigneeId: bigint | null;
      assignedBy: string | null;
      assignedAt: Date | null;
      doneBy: string | null;
      doneAt: Date | null;
      note: string | null;
      websiteId: bigint | null;
      linkedId: bigint | null;
      brief: string | null;
      acceptedAt: Date | null;
      contactedAt: Date | null;
      contactMethod: string | null;
      nextAt: Date | null;
      nextStep: string | null;
      followedAt: Date | null;
      followupNote: string | null;
      mapped: bigint | null;
      matterAssignee: bigint | null;
      matterProposed: bigint | null;
      matterFirstContactAt: Date | null;
      assignmentOriginal: string | null;
    }[]
  >`SELECT t.id,t.peer,t.lane,t.basis,COALESCE(l.created_at,e.occurred_at) receivedAt,m.id original,a.id archived,b.id box,b.archive_generation generation,
    ${businessReceipt} businessReceivedAt,
    t.source_user_id sourceOwner,COALESCE(a.message_id,m.message_id) messageId,COALESCE(a.sender,m.from_address) originalSender,
    t.assignee_id assigneeId,COALESCE(s.nickname,s.username) assignee,COALESCE(assigner.nickname,assigner.username) assignedBy,t.assigned_at assignedAt,
    COALESCE(d.nickname,d.username) doneBy,t.done_at doneAt,t.note,t.website_lead_id websiteId,l.customer_id linkedId,t.brief,t.accepted_at acceptedAt,
    t.contacted_at contactedAt,t.contact_method contactMethod,t.next_at nextAt,t.next_step nextStep,
    t.followed_at followedAt,t.followup_note followupNote,COALESCE(sm.id,${repeatMatter}) mapped,sm.assignee_id matterAssignee,sm.proposed_id matterProposed,
    CASE WHEN ${manager} OR sm.assignee_id=${context.userId} THEN sm.first_contact_at END matterFirstContactAt,
    ${manager && listStatus === "unassigned" ? Prisma.sql`CASE WHEN t.assignee_id IS NULL AND t.done_at IS NULL
      AND t.basis='运营公共收件' AND t.website_lead_id IS NULL AND ${validSource}
      AND BINARY LOWER(TRIM(t.peer))=BINARY LOWER(TRIM(IF(a.id IS NOT NULL,a.sender,m.from_address)))
      AND CHAR_LENGTH(COALESCE(IF(a.id IS NOT NULL,a.text,m.text_content),''))<=12000
      AND CHAR_LENGTH(COALESCE(IF(a.id IS NOT NULL,a.html,m.html_content),''))<=48000
      THEN CAST(JSON_OBJECT('subject',COALESCE(IF(a.id IS NOT NULL,a.subject,m.subject),''),
        'text',IF(a.id IS NOT NULL,a.text,m.text_content),'html',IF(a.id IS NOT NULL,a.html,m.html_content),
        'attachments',IF(a.id IS NOT NULL,a.attachment_details,m.attachment_details),
        'isReply',IF(a.id IS NOT NULL,${archivedReply},m.is_thread_reply)) AS CHAR) END` : Prisma.sql`NULL`} assignmentOriginal
    ${taskSource} ${matterLink}
    LEFT JOIN users s ON s.id=t.assignee_id LEFT JOIN users assigner ON assigner.id=t.assigned_by LEFT JOIN users d ON d.id=t.done_by
    WHERE ${scope} AND ${actionableSource} AND ${disposition} AND ${taskId ? Prisma.sql`t.id=${taskId}` : conditions[listStatus]}
    ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  const status = taskId && rows.length ? rows[0].doneAt ? "done" : rows[0].acceptedAt ? "assigned" : rows[0].assignee ? "waiting" : "unassigned" : listStatus;
  const [matches, replies, customerDeadlines, supplements, receivedForwards, internal, reviews] = await Promise.all([
    matchCustomerAddresses(prisma, [...new Set(rows.filter(r => !r.websiteId).map((r) => r.peer.trim().toLowerCase()))],
      manager ? null : context.userId),
    readVerifiedReplies(context.userId, rows.filter(row => !row.websiteId)),
    readCustomerDeadlines(rows.map(row => row.id)),
    manager ? readFirstContactMailSupplements({ taskIds: rows.map(row => row.id) }) : [],
    readSalesTaskForwards(context, rows.map(row => row.id)),
    readInternalHandoffs(rows, context.userId, manager),
    manager && status === "unassigned"
      ? assignmentOriginals(context, { scope, conditions }, disposition, rows.map(row => row.id))
          .then(sources => Promise.all(sources.map(async source => [source.id, { source, record: await readAssignment(source) }] as const)))
      : [],
  ]);
  const reviewByTask = new Map(reviews);
  const supplementsByTask = Map.groupBy(supplements.filter(row => row.sourceUserId === context.userId), row => row.taskId);
  const calendar = responseWorkCalendar(process.env.CRM_RESPONSE_WORK_CALENDAR);
  const now = new Date();
  const linkedIds = rows.flatMap(row => row.linkedId ? [row.linkedId] : []);
  const visibleCustomers = linkedIds.length ? await prisma.customer.findMany({
    where: { ...await getCustomerAccessWhere(context), id: { in: linkedIds } },
    select: { id: true, ownerId: true, userId: true, publicSeaStatus: true, category: true },
  }) : [];
  const linkedCustomers = new Map(visibleCustomers.map(customer => [customer.id, customer]));
  const matchesByAddress = Map.groupBy(matches, match => match.email);
  const inactive = new Set(departures.map(departure => departure.userId));
  const availableSellers = users.filter(user => canReceiveSalesHandoff(user.email) && !inactive.has(user.id))
    .map(user => ({ id: user.id, name: user.nickname || user.username, email: user.email }));
  const territories = configuredProjectMarkets(manager && listStatus === "unassigned" ? process.env.CRM_SALES_PROJECT_MARKETS : undefined);
  const links = new Map<string, string | null>();
  for (const match of matches) {
    links.set(
      match.email,
      links.has(match.email) || match.visibility !== "private"
        ? null
        : String(match.id),
    );
  }
  return {
    status,
    statuses,
    counts,
    page,
    pages,
    taskOnly: taskId !== null,
    sales: users
      .filter((user) => canReceiveSalesHandoff(user.email))
      .map((user) => ({
        id: String(user.id),
        name: user.nickname || user.username,
      })),
    items: rows.map((row) => {
      const copy = pairs.find(pair=>pair.first.task===row.id)?.copy;
      const customerDeadline = customerDeadlines.get(row.id);
      const timing = row.businessReceivedAt ? responseTiming(row.businessReceivedAt, customerDeadline?.deadlineAt ?? null, calendar) : null;
      const remindAt = timing?.remindAt ?? customerDeadline?.deadlineAt ?? null;
      const reply = replies.get(row.id) ?? null;
      const linked = row.linkedId ? linkedCustomers.get(row.linkedId) : null;
      const buyers = row.websiteId
        ? linked ? [{ id: linked.id, owner: linked.ownerId ?? linked.userId,
          visibility: linked.category === "测试数据" ? "test" : linked.publicSeaStatus }] : []
        : matchesByAddress.get(row.peer.trim().toLowerCase()) ?? [];
      const review = reviewByTask.get(row.id);
      return {
      review: review ? assignmentAdvice(review.source, review.record, { buyers, sellers: availableSellers, territories }) : null,
      customerId: row.websiteId
        ? linked ? String(linked.id) : null
        : links.get(row.peer.trim().toLowerCase()) ?? null,
      assignmentSuggestion: manager && status === "unassigned" && !row.assigneeId && !row.mapped && !row.doneAt
        ? suggestFirstContact(buyers, availableSellers, territories, row.assignmentOriginal ? JSON.parse(row.assignmentOriginal) : null)
        : null,
      id: String(row.id),
      peer: row.peer,
      receivedAt: row.receivedAt,
      businessReceivedAt: row.businessReceivedAt,
      responseDeadline: timing?.deadline ?? null,
      workReminder: timing?.workReminder ?? null,
      reminderDue: !!remindAt && remindAt <= now && !row.contactedAt && !row.doneAt && !row.matterFirstContactAt && reply?.state !== "sent",
      priorityCustomer: timing?.priorityCustomer ?? !!customerDeadline,
      customerDeadline: customerDeadline ? {
        id: String(customerDeadline.id), at: customerDeadline.deadlineAt, evidence: customerDeadline.evidence,
      } : null,
      reply,
      assignee: row.assignee,
      assignedBy: row.assignedBy,
      assignedAt: row.assignedAt,
      doneBy: row.doneBy,
      doneAt: row.doneAt,
      note: row.note,
      brief: row.brief,
      supplements: (supplementsByTask.get(row.id) ?? []).map(mail => ({
        href: `/dashboard/mail/archive?id=${mail.archiveId}`, subject: mail.subject,
      })),
      receivedForwards: receivedForwards.get(row.id) ?? [],
      internalHandoff: internal.get(row.id) ?? null,
      repeated: copy ? {task:String(copy.task),id:String(copy.inbox),href:copyHref(copy)} : null,
      acceptedAt: row.acceptedAt,
      contactedAt: row.contactedAt ?? row.matterFirstContactAt,
      contactMethod: row.contactMethod,
      nextAt: row.nextAt,
      nextStep: row.nextStep,
      followedAt: row.followedAt,
      followupNote: row.followupNote,
      mapped: row.mapped !== null,
      matterHref: row.mapped !== null && (manager || row.matterAssignee === context.userId || row.matterProposed === context.userId)
        ? `/dashboard?view=workbench&matter=${row.mapped}` : null,
      website: row.websiteId !== null,
      basis: manager ? row.basis : null,
      lane: manager ? row.lane : null,
      source: !manager
        ? null
        : row.websiteId !== null ? "/dashboard/leads?websiteLeadId=" + row.websiteId
        : row.archived !== null
          ? "/dashboard/mail/archive?id=" + row.archived
          : "/dashboard/mail/evidence?" +
            new URLSearchParams({
              source: "inbox",
              id: String(row.original),
              account: String(row.box),
              generation: String(row.generation),
            }),
      };
    }),
  };
}

export type ContactAction =
  | { action: "assign"; salesId: string; brief: string }
  | { action: "accept" }
  | { action: "complete"; note: string; contactedAt: string; method: string; nextAt: string; nextStep: string }
  | { action: "follow"; note: string }
  | { action: "link_supplement"; archiveId: string; evidence: string }
  | { action: "customer_deadline"; at: string; evidence: string; previous: string | null };

export async function changeFirstContact(
  actorId: bigint,
  taskId: bigint,
  command: ContactAction,
) {
  return prisma.$transaction(async (tx) => {
    const [actor] = await tx.$queryRaw<
      { teamRole: string; email: string }[]
    >`SELECT team_role teamRole,email FROM users
      WHERE id=${actorId} AND role='user' AND status=1 AND deleted_at IS NULL FOR UPDATE`;
    const assign = command.action === "assign";
    const deadline = command.action === "customer_deadline";
    const manager = !!actor && ["owner", "admin"].includes(actor.teamRole);
    const managing = assign || command.action === "link_supplement" || (deadline && manager);
    if (
      !actor ||
      (managing
        ? !manager
        : actor.teamRole !== "sales" || !canReceiveSalesHandoff(actor.email))
    )
      return "forbidden" as const;
    if (managing && (await repeatedRequests(tx,actorId)).some(pair=>pair.copy.task===taskId)) return "mapped" as const;
    if (command.action === "link_supplement") {
      const archiveId = BigInt(command.archiveId);
      const review = await readMailSupplementReview(actorId, archiveId, tx, taskId);
      if (!review) return "missing" as const;
      if (review.state === "linked" && review.taskId === taskId) return "ok" as const;
      if (review.state !== "review" || !review.candidates.some(candidate => candidate.id === taskId))
        return "supplementConflict" as const;
      await tx.firstContactMailSupplement.create({
        data: { taskId, archiveId, evidence: command.evidence, confirmedAt: new Date() },
      });
      return "ok" as const;
    }
    if (command.action === "assign") {
      const [sales] = await tx.$queryRaw<
        { email: string }[]
      >`SELECT email FROM users
        WHERE id=${BigInt(command.salesId)} AND role='user' AND team_role='sales' AND status=1 AND deleted_at IS NULL FOR UPDATE`;
      if (!sales || !canReceiveSalesHandoff(sales.email))
        return "ineligible" as const;
    }
    const scope = managing
      ? Prisma.sql`t.source_user_id=${actorId}`
      : Prisma.sql`t.assignee_id=${actorId}`;
    const [task] = await tx.$queryRaw<
      { assignee: bigint | null; done: Date | null; accepted: Date | null; followed: Date | null;
        nextAt: Date | null; received: Date }[]
    >`SELECT t.assignee_id assignee,t.done_at done,t.accepted_at accepted,t.followed_at followed,t.next_at nextAt,
      COALESCE(l.created_at,e.occurred_at) received
      ${taskSource} WHERE t.id=${taskId} AND ${scope} AND ${actionableSource}
        AND ${await acceptedMailDisposition(managing ? actorId : undefined)} FOR UPDATE`;
    if (!task) return "missing" as const;
    if (command.action === "customer_deadline") {
      const at = new Date(command.at);
      if (!Number.isFinite(+at) || at.getUTCFullYear() < 2000 || at.getUTCFullYear() > 2100) return "invalidDeadline" as const;
      const saved = await tx.firstContactCustomerDeadline.findFirst({
        where: { taskId }, orderBy: { id: "desc" }, select: { id: true, deadlineAt: true, evidence: true },
      });
      if (saved && +saved.deadlineAt === +at && saved.evidence === command.evidence) return "ok" as const;
      if ((saved ? String(saved.id) : null) !== command.previous) return "conflict" as const;
      await tx.firstContactCustomerDeadline.create({ data: { taskId, deadlineAt: at, evidence: command.evidence, recordedBy: actorId } });
      return "ok" as const;
    }
    if (await tx.salesMatter.findUnique({ where: { legacyTaskId: taskId }, select: { id: true } }) ||
      await tx.operatorForwardReceipt.findFirst({ where: { taskId, status: "same_matter", matterId: { not: null } }, select: { archiveId: true } }))
      return "mapped" as const;
    const now = new Date();
    let data: Prisma.FirstContactTaskUpdateInput;
    switch (command.action) {
      case "assign":
        if (task.done || task.assignee !== null) return "conflict" as const;
        data = { assigneeId: BigInt(command.salesId), assignedAt: now, assignedBy: actorId, brief: command.brief };
        break;
      case "accept":
        if (task.accepted || task.done) return "conflict" as const;
        data = { acceptedAt: now };
        break;
      case "complete": {
        if (!task.accepted || task.done) return "conflict" as const;
        const contactedAt = new Date(command.contactedAt);
        const nextAt = new Date(command.nextAt);
        if (contactedAt > now || contactedAt.getTime() < Math.floor(task.received.getTime() / 60000) * 60000 || nextAt <= contactedAt) return "invalidTime" as const;
        data = { doneAt: now, doneBy: actorId, note: command.note, contactedAt, contactMethod: command.method,
          nextAt, nextStep: command.nextStep };
        break;
      }
      case "follow":
        if (!task.done || !task.nextAt || task.followed) return "conflict" as const;
        data = { followedAt: now, followupNote: command.note };
        break;
    }
    await tx.firstContactTask.update({ where: { id: taskId }, data });
    return "ok" as const;
  });
}
