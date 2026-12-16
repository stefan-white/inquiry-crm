import "server-only";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import type { TeamUserContext } from "@/lib/team-permissions";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { digest } from "./classify";
import { matchesAttachmentResendBody } from "./forward-resend";
import { verifiedManagedInbox } from "./managed-inbox";
import { verifiedMirrors } from "./archive-mirror";
import { readSentScope } from "./forward-sent-scope";
import { verifiedSiteForwards, type QuotedReply } from "./site-forwards";
import { participantEvidence } from "./forward-participants";
import { directBuyerEnvelope, matchesUnprefixedReply } from "./participant-role";
import { websiteSubject } from "./site-forward-origin";
import { automaticPeer, emailAddress, forwarded, forwardOrigin, publicMailboxes, reviewChannels } from "./identity";
import { currentInbox } from "./store";
import { buyerRequests, matterMailSignal } from "./matter-mail-signal";

type SalesBindings = Awaited<ReturnType<typeof salesMailBindings>>;
type VerifiedForward = { archiveId: string; sellerId: string; peer: string };
type Message = {
  id: bigint; messageId: string; parentId: string; at: Date; mailboxAt: Date | null; sender: string; subject: string;
  body: string; recipients: unknown; attachmentCount: number | bigint | null; kind: "inbox" | "sent"; mailbox: string;
};
type Entry = {
  siteQuote?: boolean;
  id: bigint; parentId: bigint; at: Date; kind: "buyer" | "reply" | "bounce";
  attachmentCount: number | null; href: string | null; parentHref: string | null; attachmentResend?: boolean; visibleInboxId?: bigint;
  evidenceKey: string; signal: ReturnType<typeof matterMailSignal>;
  requests: ReturnType<typeof buyerRequests>;
};

function evidence(row: Message, kind: Entry["kind"]): Pick<Entry, "evidenceKey" | "signal" | "requests"> {
  const direction = kind === "buyer" ? "customer" : kind === "reply" ? "sales" : "bounce";
  return {
    evidenceKey: digest(JSON.stringify([emailAddress(row.sender), row.messageId])),
    signal: matterMailSignal(direction, row.body),
    requests: buyerRequests(direction, row.body),
  };
}

const messageId = /^<[^<>\s]+@[^<>\s]+>$/;
const replySubject = /^(?:re|aw|sv|ynt|回复|答复)\s*[:：]/i;
const systemSubject = /^(?:automatic reply|out of office|delivery (?:status|failure)|undeliverable|自动回复|系统退信|已读回执)/i;
const failureSubject = /^(?:undeliverable\b|delivery (?:failure|status notification\s*\(failure\))|系统退信|投递失败)/i;
const oneDay = 86400000;

function directRecipients(input: unknown) {
  const to = (input as { to?: unknown })?.to;
  if (!Array.isArray(to)) return [];
  return to.flatMap(recipient => typeof recipient?.address === "string" ? [emailAddress(recipient.address)] : []);
}

export function reportedDeliveryFailure(sender: string, subject: string, body: string, buyer: string) {
  const [local, domain] = emailAddress(sender).split("@");
  if (!domain || domain !== emailAddress(buyer).split("@")[1] || !/^(?:postmaster|mailer-daemon)$/.test(local) ||
      !failureSubject.test(subject)) return false;
  const report = body.split(/\r?\n/).slice(0, 25).join("\n");
  const addresses: string[] = report.toLowerCase().match(/[^\s<>@,;():]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [];
  return /(?:delivery (?:has )?failed|could not be delivered|undeliverable|投递失败|无法投递)/i.test(report) &&
    addresses.includes(emailAddress(buyer));
}

function correspondenceKind(row: Message, parent: { kind: "forward" | Entry["kind"] }, buyer: string) {
  const sender = emailAddress(row.sender);
  const recipients = directRecipients(row.recipients);
  if (row.kind === "sent") {
    return sender === row.mailbox && recipients.includes(buyer) && replySubject.test(row.subject.trim()) ? "reply" : null;
  }
  if (!recipients.includes(row.mailbox)) return null;
  if (sender === buyer && !systemSubject.test(row.subject.trim())) return "buyer";
  if (parent.kind === "reply" && reportedDeliveryFailure(sender, row.subject.trim(), row.body, buyer)) return "bounce";
  return null;
}

async function findAttachmentResend(account: SalesBindings[number], sent: Message, bounce: Message) {
  const sentAt = sent.mailboxAt;
  const bounceAt = bounce.mailboxAt;
  if (!sentAt || !bounceAt || !sent.attachmentCount || sent.body.length > 12000 ||
      bounceAt <= sentAt || +bounceAt - +sentAt > oneDay) return null;
  const from = new Date(+sentAt - oneDay);
  const until = new Date(+bounceAt + oneDay);
  const candidates = await prisma.$queryRaw<(Message & { hasReply: number | bigint })[]>`
    SELECT a.id,a.message_id messageId,original.message_id parentId,a.mailbox_at at,a.mailbox_at mailboxAt,
      a.sender,LEFT(a.subject,500) subject,LEFT(a.text,12001) body,a.recipients,
      a.attachment_count attachmentCount,a.kind,${account.email} mailbox,
      (a.reply_header_key IS NOT NULL OR COALESCE(NULLIF(TRIM(a.recipients->>'$.inReplyTo'),'null'),'')<>''
        OR COALESCE(JSON_LENGTH(a.recipients->'$.references'),0)>0
        OR COALESCE(a.recipients->>'$.threadReply'='true',FALSE)) hasReply
    FROM mail_folder_messages original
    JOIN mail_accounts b ON b.id=original.account_id AND b.user_id=original.user_id
      AND b.archive_generation=original.connection_version AND b.status=1 AND b.deleted_at IS NULL
    JOIN mail_folder_messages a ON a.user_id=b.user_id AND a.account_id=b.id AND a.connection_version=b.archive_generation
      AND a.kind='sent' AND a.occurred_at BETWEEN ${from} AND ${until}
      AND a.mailbox_at BETWEEN ${from} AND LEAST(${until},UTC_TIMESTAMP(3))
      AND BINARY a.sender=BINARY original.sender AND BINARY a.subject=BINARY original.subject
      AND a.recipients->'$.to' <=> original.recipients->'$.to' AND a.recipients->'$.cc' <=> original.recipients->'$.cc'
      AND a.recipients->>'$.bccCount'='0' AND original.recipients->>'$.bccCount'='0'
    WHERE original.id=${sent.id} AND original.account_id=${account.accountId} AND original.user_id=${account.custodianId}
      AND original.connection_version=${Number(account.generation)}
    ORDER BY a.mailbox_at,a.id LIMIT 41`;
  if (candidates.length === 41) return null;
  const matches = candidates.filter(candidate => candidate.at > bounceAt &&
    candidate.attachmentCount !== null && Number(candidate.attachmentCount) === 0 &&
    !Number(candidate.hasReply) && candidate.messageId !== sent.messageId && messageId.test(candidate.messageId) &&
    matchesAttachmentResendBody(sent.body, candidate.body));
  if (matches.length !== 1) return null;
  const [resend] = matches;
  const otherPossibleOriginal = candidates.some(candidate => candidate.id !== sent.id && candidate.at < resend.at &&
    !!candidate.attachmentCount && matchesAttachmentResendBody(candidate.body, resend.body));
  return otherPossibleOriginal ? null : resend;
}

async function visibleCopies(viewer: bigint, lanes: SalesBindings, messages: bigint[]) {
  const owned = lanes.filter(binding => binding.custodianId === viewer);
  if (!owned.length || !messages.length) return new Map<bigint, bigint>();
  const rows = await prisma.$queryRaw<{ sourceId: bigint; visibleId: bigint }[]>`
    WITH lanes AS (${bindingRows(owned)})
    SELECT a.id sourceId,MIN(copy.id) visibleId
    FROM mail_folder_messages a JOIN lanes lane
    JOIN mail_accounts b ON b.id=lane.account_id AND b.user_id=lane.custodian
      AND b.archive_generation=lane.generation AND b.status=1 AND b.deleted_at IS NULL
    JOIN mail_folder_messages copy ON copy.user_id=b.user_id AND copy.account_id=b.id
      AND copy.connection_version=b.archive_generation AND copy.kind=a.kind AND copy.occurred_at=a.occurred_at
      AND BINARY copy.message_id=BINARY a.message_id AND BINARY copy.sender=BINARY a.sender
      AND BINARY copy.subject=BINARY a.subject AND BINARY copy.text=BINARY a.text AND BINARY copy.html=BINARY a.html
      AND copy.recipients->'$.to' <=> a.recipients->'$.to' AND copy.recipients->'$.cc' <=> a.recipients->'$.cc'
    WHERE a.id IN (${Prisma.join(messages)})
    GROUP BY a.id`;
  return new Map(rows.map(row => [row.sourceId, row.visibleId]));
}

export async function readVerifiedForwardThread(viewer: bigint, lanes: SalesBindings, proof: VerifiedForward) {
  return readThread(viewer, lanes, proof, viewer, false);
}

export async function readSiteForwardReview(context: TeamUserContext, selected?: string) {
  if (!context.isCompanyManager) return [];
  const proofs = await verifiedSiteForwards(context);
  const lanes = await salesMailBindings(prisma);
  const results = [];
  for (const proof of proofs) {
    const bindings = lanes.filter(lane => String(lane.salespersonId) === proof.sellerId &&
      (lane.accountId === proof.personal || lane.custodianId === context.userId));
    const managed = bindings.some(lane => lane.custodianId === context.userId);
    const thread = managed && proof.hasReply
      ? await readThread(context.userId, bindings, proof, context.userId, true, undefined, undefined, proof.quoted) : null;
    // A mismatched managed copy must not expose the seller's body, time, requests
    // or link. Preserve the other originals that the manager can verify directly.
    const missing = thread?.entries.filter(entry => !entry.href && entry.kind === "buyer").map(entry => entry.id) ?? [];
    const supplements = await verifiedManagedInbox(context.userId, bindings, missing);
    const visible = thread?.entries.flatMap(entry => {
      if (entry.href && entry.visibleId) return [entry];
      const copy = supplements.get(entry.id);
      if (!copy) return [];
      return [{ ...entry, href: copy.href, visibleInboxId: copy.id, attachmentCount: null }];
    }) ?? [];
    const incomplete = !!thread && visible.length !== thread.entries.length;
    const unavailable = !managed || (proof.hasReply && (!thread || (incomplete && !visible.length)));
    const source = "/dashboard/mail/evidence?" + new URLSearchParams({ source:"inbox", id:String(proof.sourceId),
      account:String(proof.account), generation:String(proof.generation) });
    const responded = visible.some(entry => entry.kind === "reply");
    const scope = selected===proof.archiveId && !responded && managed ? await readSentScope(context,{
      salesperson:BigInt(proof.sellerId), mailbox:proof.seller, after:proof.sentAt, parent:proof.forwardMid, peer:proof.peer,
    }) : null;
    results.push({ source, subject: proof.subject, seller: proof.seller, sentAt: proof.sentAt,
      receivedAt: proof.receivedAt, id: proof.archiveId, unavailable, incomplete, responded, scope,
      thread: !thread || unavailable ? null : { ...thread, entries: visible } });
  }
  return results;
}

type Participation = Awaited<ReturnType<typeof participantEvidence>>[number];
async function participantThread(context: TeamUserContext, proof: Participation, lanes: SalesBindings) {
  const { row, peer, verified } = proof;
  const own = row.sellerId === context.userId && context.teamRole === "sales";
  if (!own && !(context.isCompanyManager && row.operator === context.userId)) return null;
  if (!verified || !peer || !row.copyId) return null;
  const bindings = lanes.filter(lane => lane.salespersonId === row.sellerId &&
    (lane.accountId === row.accountId || lane.custodianId === context.userId));
  if (!bindings.some(lane => lane.custodianId === context.userId)) return null;
  const quoted = forwardOrigin(row.body,row.subject,reviewChannels([],[]),true);
  const thread = await readThread(context.userId, bindings, {
    archiveId: String(row.archiveId), sellerId: String(row.sellerId), peer,
  }, row.operator, true, {id: row.copyId, at: row.at, accountId: row.accountId, mailbox: row.mailbox,
    messageId: row.messageId}, { subject: row.subject, quote: quoted?.peer === peer && !quoted.form ? quoted.body : "" }, proof.quoted);
  if (!thread || (own && thread.entries.some(entry => !entry.href))) return null;
  const entries = thread.entries.filter(entry => entry.href && entry.visibleId);
  return { ...thread, entries, incomplete: entries.length !== thread.entries.length };
}

export async function readParticipantReview(context: TeamUserContext, selected?: string) {
  if (!context.isCompanyManager) return [];
  const [proofs, lanes] = await Promise.all([participantEvidence(context),salesMailBindings(prisma)]);
  const results = [];
  for (const proof of proofs) {
    const {row,slot} = proof;
    const hasEvidence = row.hasReply || proof.quoted.length > 0;
    const thread = hasEvidence ? await participantThread(context,proof,lanes) : null;
    const responded = !!thread?.entries.some(entry => entry.kind === "reply");
    const reason = !proof.verified ? "原信与副本存在差异，需核对" : !row.copyId ? "缺少本人收件归档副本" :
      !proof.peer ? "原始客户地址待核" : !hasEvidence ? "已采集邮件中未发现直接引用本次转发的发件" :
      !responded ? "回复对象或托管副本待核" : null;
    const scope = selected===String(row.archiveId) && !responded && proof.verified ? await readSentScope(context,{
      salesperson:row.sellerId, mailbox:row.mailbox, after:row.sentAt, parent:row.messageId, peer:proof.peer,
    }) : null;
    results.push({ id: String(row.archiveId), sentAt:row.sentAt, subject:row.subject, role:slot.role, to:slot.to, cc:slot.cc, scope,
      seller:row.mailbox, responded, thread, reason });
  }
  return results;
}

export async function readPersonalForwardThread(context: TeamUserContext, inboxId: bigint) {
  const senders = [...publicMailboxes()];
  if (context.teamRole !== "sales" || !senders.length) return null;
  const rows = await prisma.$queryRaw<{
    operator: bigint; archiveId: bigint; accountId: bigint; subject: string; body: string; shared: number;
  }[]>`
    SELECT f.user_id operator,f.id archiveId,b.id accountId,received.subject,LEFT(received.text,20000) body,
      (JSON_LENGTH(f.recipients->'$.to')>1 OR JSON_LENGTH(f.recipients->'$.cc')>0) shared
    FROM mail_messages m
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_folder_messages received ON received.account_id=b.id AND received.user_id=b.user_id
      AND received.connection_version=b.archive_generation AND received.kind='inbox'
      AND received.occurred_at=m.received_at AND BINARY received.message_id=BINARY m.message_id
      AND BINARY received.subject=BINARY m.subject AND BINARY LOWER(TRIM(received.sender))=BINARY LOWER(TRIM(m.from_address))
    JOIN mail_folder_messages f ON f.message_id=received.message_id AND BINARY f.message_id=BINARY received.message_id
      AND f.kind='sent' AND f.occurred_at=received.occurred_at AND BINARY f.sender=BINARY received.sender
      AND BINARY f.subject=BINARY received.subject AND BINARY f.text=BINARY received.text
    JOIN mail_accounts op ON op.id=f.account_id AND op.user_id=f.user_id AND op.archive_generation=f.connection_version
      AND op.status=1 AND op.deleted_at IS NULL AND LOWER(TRIM(op.email)) IN (${Prisma.join(senders)})
    JOIN users keeper ON keeper.id=op.user_id AND keeper.status=1 AND keeper.deleted_at IS NULL
      AND keeper.role='user' AND keeper.team_role IN ('owner','admin')
    WHERE m.id=${inboxId} AND m.user_id=${context.userId} AND ${Prisma.raw(currentInbox)}
      AND BINARY LOWER(TRIM(b.email))=BINARY ${emailAddress(context.email)}
      AND BINARY LOWER(TRIM(op.email))=BINARY LOWER(TRIM(f.sender))
    LIMIT 2`;
  if (!rows.length) return readInboxOnlyForward(context, inboxId, senders);
  if (rows.length !== 1 || !forwarded.test(rows[0].subject)) return null;
  const original = rows[0];
  if (original.shared) {
    const proofs = await participantEvidence(context,inboxId);
    const [proof] = proofs;
    if (proofs.length !== 1 || proof.row.archiveId !== original.archiveId ||
        proof.row.accountId !== original.accountId || proof.row.operator !== original.operator) return null;
    const thread = await participantThread(context,proof,await salesMailBindings(prisma,original.accountId));
    if (!thread) return null;
    return { ...thread, inboxOnly:false, participation:proof.slot.role, websiteVerified:proof.website };
  }
  if (websiteSubject.test(original.subject)) {
    const proofs = await verifiedSiteForwards(context, inboxId);
    const [proof] = proofs;
    if (proofs.length !== 1 || proof.personal !== original.accountId ||
        proof.archiveId !== String(original.archiveId) || proof.operator !== original.operator) return null;
    const lanes = (await salesMailBindings(prisma, original.accountId)).filter(lane =>
      lane.salespersonId === context.userId && lane.custodianId === context.userId);
    const thread = await readThread(context.userId, lanes, proof, original.operator, true, undefined, undefined, proof.quoted);
    if (!thread || thread.entries.some(entry => !entry.href)) return null;
    return { ...thread, inboxOnly: false, websiteVerified: true };
  }
  const origin = forwardOrigin(original.body, original.subject, reviewChannels([], []), true);
  if (!origin || origin.form || origin.peer === emailAddress(context.email)) return null;
  const lanes = (await salesMailBindings(prisma, original.accountId)).filter(lane =>
    lane.salespersonId === context.userId && lane.custodianId === context.userId);
  const thread = await readThread(context.userId, lanes, {
    archiveId: String(original.archiveId), sellerId: String(context.userId), peer: origin.peer,
  }, original.operator, true);
  if (!thread || thread.entries.some(entry => !entry.href)) return null;
  return { ...thread, inboxOnly: false };
}

type ThreadRoot = { id: bigint; messageId: string; at: Date; accountId: bigint; mailbox: string };

// The personal inbox can outlive its archive copy. Never use it to override a conflicting archive.
async function inboxOnlyRoot(senders: string[], address: string, owner: bigint,
  lookup: { inboxId: bigint } | { sentId: bigint; operator: bigint; personal: bigint }) {
  const scope = "inboxId" in lookup ? Prisma.sql`m.id=${lookup.inboxId}` :
    Prisma.sql`f.id=${lookup.sentId} AND f.user_id=${lookup.operator} AND b.id=${lookup.personal}
      AND JSON_LENGTH(m.to_address)=1
      AND BINARY LOWER(TRIM(m.to_address->>'$[0].address'))=BINARY LOWER(TRIM(b.email))`;
  const matches = await prisma.$queryRaw<(ThreadRoot & {
    operator: bigint; archiveId: bigint; subject: string; body: string; generation: number;
  })[]>`
    SELECT m.id,m.message_id messageId,COALESCE(m.delivery_at,m.received_at) at,b.id accountId,
      LOWER(TRIM(b.email)) mailbox,b.archive_generation generation,f.user_id operator,f.id archiveId,
      m.subject,LEFT(m.text_content,20000) body
    FROM mail_messages m
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_folder_messages f ON BINARY f.message_id=BINARY m.message_id AND f.kind='sent'
      AND f.occurred_at=m.received_at AND BINARY LOWER(TRIM(f.sender))=BINARY LOWER(TRIM(m.from_address))
      AND BINARY f.subject=BINARY m.subject AND BINARY f.text=BINARY m.text_content
    JOIN mail_accounts op ON op.id=f.account_id AND op.user_id=f.user_id AND op.archive_generation=f.connection_version
      AND op.status=1 AND op.deleted_at IS NULL AND LOWER(TRIM(op.email)) IN (${Prisma.join(senders)})
      AND BINARY LOWER(TRIM(op.email))=BINARY LOWER(TRIM(f.sender))
    JOIN users keeper ON keeper.id=op.user_id AND keeper.status=1 AND keeper.deleted_at IS NULL
      AND keeper.role='user' AND keeper.team_role IN ('owner','admin')
    WHERE ${scope} AND m.user_id=${owner} AND ${Prisma.raw(currentInbox)}
      AND BINARY LOWER(TRIM(b.email))=BINARY ${address}
      AND JSON_LENGTH(f.recipients->'$.to')=1
      AND BINARY LOWER(TRIM(f.recipients->>'$.to[0].address'))=BINARY LOWER(TRIM(b.email))
      AND NOT EXISTS (SELECT 1 FROM mail_folder_messages a WHERE a.account_id=b.id AND a.user_id=b.user_id
        AND a.connection_version=b.archive_generation AND a.kind='inbox' AND BINARY a.message_id=BINARY m.message_id)
      AND NOT EXISTS (SELECT 1 FROM mail_messages duplicate WHERE duplicate.account_id=b.id AND duplicate.user_id=b.user_id
        AND duplicate.id<>m.id AND duplicate.deleted_at IS NULL AND BINARY duplicate.message_id=BINARY m.message_id)
    LIMIT 2`;
  if (matches.length !== 1 || !forwarded.test(matches[0].subject)) return null;
  const root = matches[0];
  const origin = forwardOrigin(root.body, root.subject, reviewChannels([], []), true);
  if (!origin || origin.form || origin.peer === root.mailbox) return null;
  return { ...root, id: -root.id, peer: origin.peer };
}

async function readInboxOnlyForward(context: TeamUserContext, inboxId: bigint, senders: string[]) {
  const root = await inboxOnlyRoot(senders, emailAddress(context.email), context.userId, { inboxId });
  if (!root) return null;
  const lanes = (await salesMailBindings(prisma, root.accountId)).filter(lane => lane.salespersonId === context.userId &&
    lane.custodianId === context.userId && lane.generation === root.generation && lane.email === root.mailbox);
  const thread = await readThread(context.userId, lanes, {
    archiveId: String(root.archiveId), sellerId: String(context.userId), peer: root.peer,
  }, root.operator, true, root);
  if (!thread || thread.entries.some(entry => !entry.href)) return null;
  return { ...thread, inboxOnly: true };
}

export type ForwardThread = Awaited<ReturnType<typeof readVerifiedForwardThread>>;

export async function personalForwardGap(context: TeamUserContext, inboxId: bigint) {
  const senders = [...publicMailboxes()];
  if (context.teamRole !== "sales" || !senders.length) return null;
  const rows = await prisma.$queryRaw<{
    archive: bigint | null; sameSubject: number; sameEnvelope: number; subject: string;
    body: string; singleTo: number; replies: bigint;
  }[]>`
    SELECT a.id archive,m.subject,LEFT(a.text,20000) body,
      BINARY a.subject=BINARY m.subject sameSubject,
      (a.occurred_at=m.received_at AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(m.from_address))) sameEnvelope,
      (JSON_LENGTH(a.recipients->'$.to')=1 AND
        BINARY LOWER(TRIM(a.recipients->>'$.to[0].address'))=BINARY LOWER(TRIM(b.email))) singleTo,
      (SELECT COUNT(*) FROM mail_folder_messages r WHERE r.user_id=b.user_id AND r.account_id=b.id AND r.kind='sent'
        AND r.connection_version=b.archive_generation
        AND r.reply_header_key=CONVERT(SHA2(a.message_id,256) USING ascii) COLLATE ascii_bin
        AND BINARY TRIM(r.recipients->>'$.inReplyTo')=BINARY a.message_id) replies
    FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
    LEFT JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id AND a.kind='inbox'
      AND a.connection_version=b.archive_generation AND BINARY a.message_id=BINARY m.message_id
    WHERE m.id=${inboxId} AND m.user_id=${context.userId} AND b.status=1 AND b.deleted_at IS NULL
      AND BINARY LOWER(TRIM(b.email))=BINARY ${emailAddress(context.email)}
      AND LOWER(TRIM(m.from_address)) IN (${Prisma.join(senders)}) AND ${Prisma.raw(currentInbox)}
    LIMIT 2`;
  const [mail] = rows;
  if (!mail || !forwarded.test(mail.subject)) return null;
  if (!mail.archive) return "收到的转发仍可查看，当前邮箱绑定中未找到对应的收件归档副本。";
  if (rows.length > 1) return "同一邮件标识对应多份收件归档。";
  if (!mail.sameSubject) return "收件记录与归档副本的主题不一致。";
  if (!mail.sameEnvelope) return "收件记录与归档副本的发件人或时间不一致。";
  if (!mail.singleTo) {
    if (websiteSubject.test(mail.subject)) {
      const participants = await participantEvidence(context, inboxId);
      if (participants.length === 1 && participants[0].verified && participants[0].website && participants[0].peer)
        return "已核对官网表单。多人收件，主责待核。同地址发件仅供比对，需核对回复所引用的原信。";
    }
    return "转发原件无法确认你是唯一主收件人。";
  }
  if (websiteSubject.test(mail.subject)) {
    const matches = await verifiedSiteForwards(context, inboxId);
    if (matches.length !== 1) return "未能唯一核实官网表单和转发副本。";
    return mail.replies ? "已核对官网表单，引用转发的发件尚不能确认发给了表单联系人。" :
      "已核对官网表单，已采集邮件中尚未发现直接引用这封转发的对客回复。";
  }
  const origin = forwardOrigin(mail.body,mail.subject,reviewChannels([], []),true);
  if (!origin) return "未能从转发正文确认外部发件人。";
  if (origin.form) return "转发包含平台表单，需单独核实买家。";
  if (!mail.replies) return "本人发件中未找到直接引用这封转发的回复头。";
  return "已找到引用这封转发的发件，尚不能确认与客户的往来。";
}

async function readThread(viewer: bigint, lanes: SalesBindings, proof: VerifiedForward, operator: bigint, forTask: boolean | "assigned",
  personalInbox?: ThreadRoot, participantView?: {subject: string; quote: string}, siteQuotes: QuotedReply[] = []) {
  const buyer = emailAddress(proof.peer);
  if (!buyer || automaticPeer(buyer)) return null;
  const sales = lanes.filter(binding => String(binding.salespersonId) === proof.sellerId);
  const personal = sales.filter(binding => binding.custodianId === binding.salespersonId);
  if (!personal.length) return null;
  const roots = personalInbox ? [personalInbox] : await prisma.$queryRaw<ThreadRoot[]>`
    WITH lanes AS (${bindingRows(personal)})
    SELECT received.id,received.message_id messageId,COALESCE(received.mailbox_at,received.occurred_at) at,
      b.id accountId,LOWER(TRIM(b.email)) mailbox
    FROM mail_folder_messages f
    JOIN mail_accounts source ON source.id=f.account_id AND source.user_id=f.user_id
      AND source.archive_generation=f.connection_version AND source.status=1 AND source.deleted_at IS NULL
      AND BINARY LOWER(TRIM(f.sender))=BINARY LOWER(TRIM(source.email))
    JOIN lanes
    JOIN mail_accounts b ON b.id=lanes.account_id AND b.user_id=lanes.custodian
      AND b.archive_generation=lanes.generation AND b.status=1 AND b.deleted_at IS NULL
    JOIN mail_folder_messages received ON received.user_id=b.user_id AND received.account_id=b.id
      AND received.connection_version=b.archive_generation AND received.kind='inbox'
      AND received.occurred_at=f.occurred_at AND BINARY received.message_id=BINARY f.message_id
      AND BINARY received.sender=BINARY f.sender AND BINARY received.subject=BINARY f.subject
    WHERE f.id=${BigInt(proof.archiveId)} AND f.user_id=${operator} AND f.kind='sent'
      AND JSON_LENGTH(f.recipients->'$.to')=1
      AND BINARY LOWER(TRIM(f.recipients->>'$.to[0].address'))=BINARY LOWER(TRIM(b.email))
    LIMIT 2`;
  if (!roots.length && forTask === "assigned" && personal.length === 1) {
    const [binding] = personal;
    const senders = [...publicMailboxes()];
    if (!senders.length) return null;
    const live = await inboxOnlyRoot(senders, binding.email, binding.salespersonId, {
      sentId: BigInt(proof.archiveId), operator, personal: binding.accountId,
    });
    if (!live || live.peer !== buyer || live.generation !== binding.generation) return null;
    roots.push(live);
  }
  if (roots.length !== 1 || !messageId.test(roots[0].messageId)) return null;
  const root = roots[0];
  const account = personal.find(binding => binding.accountId === root.accountId);
  if (!account || (personalInbox && account.custodianId !== viewer && !(participantView && operator === viewer))) return null;
  type Parent = { id: bigint; messageId: string; at: Date; kind: "forward" | Entry["kind"] };
  let parents: Parent[] = [{ ...root, kind: "forward" }];
  const found: Entry[] = [];
  const seen = new Set([root.messageId]);
  const sentMessages = new Map<bigint, Message>();
  const linkedResends = new Set<bigint>();
  let limited = false;
  // Only the read-only site/participant views supply quote evidence. Do not
  // turn a display association into an assignment, completed task or delivery.
  for (const candidate of siteQuotes) {
    if (seen.has(candidate.messageId) || !messageId.test(candidate.messageId) || candidate.at < root.at ||
        emailAddress(candidate.sender) !== root.mailbox || systemSubject.test(candidate.subject.trim()) ||
        !directBuyerEnvelope(candidate.recipients,buyer,publicMailboxes())) continue;
    const row: Message = {...candidate,kind:"sent",parentId:root.messageId,mailbox:root.mailbox};
    seen.add(row.messageId);
    found.push({id:row.id,parentId:root.id,at:row.at,kind:"reply",siteQuote:true,...evidence(row,"reply"),
      attachmentCount:row.attachmentCount===null?null:Number(row.attachmentCount),href:null,parentHref:null});
    sentMessages.set(row.id,row);
    parents.push({...row,kind:"reply"});
  }
  // Only a newly accepted original can enter the next frontier. The 80-message
  // budget and seen IDs bound both deep conversations and wide reply forks.
  while (parents.length && !limited) {
    const lookup = Prisma.join(parents.map(parent => Prisma.sql`
      SELECT ${parent.messageId} mid,${digest(parent.messageId)} reply_key,${parent.at} parent_at`), " UNION ALL ");
    const rows = await prisma.$queryRaw<Message[]>`
      WITH parents AS (${lookup})
      SELECT a.id,a.message_id messageId,p.mid parentId,COALESCE(a.mailbox_at,a.occurred_at) at,a.mailbox_at mailboxAt,
        a.sender,LEFT(a.subject,500) subject,LEFT(a.text,12001) body,a.recipients,
        a.attachment_count attachmentCount,a.kind,${root.mailbox} mailbox
      FROM parents p
      JOIN mail_accounts b ON b.id=${account.accountId} AND b.user_id=${account.custodianId}
        AND b.archive_generation=${Number(account.generation)} AND b.status=1 AND b.deleted_at IS NULL
      JOIN mail_folder_messages a ON a.user_id=b.user_id AND a.account_id=b.id
        AND a.connection_version=b.archive_generation AND a.kind IN ('inbox','sent')
        AND a.reply_header_key=CONVERT(p.reply_key USING ascii) COLLATE ascii_bin
        AND BINARY TRIM(a.recipients->>'$.inReplyTo')=BINARY p.mid
        AND COALESCE(a.mailbox_at,a.occurred_at) BETWEEN p.parent_at AND UTC_TIMESTAMP(3)
      ORDER BY at,a.id LIMIT 81`;
    if (rows.length === 81 || found.length + rows.length > 80) {
      limited = true;
      break;
    }
    const byParent = new Map(parents.map(parent => [parent.messageId, parent]));
    parents = [];
    for (const [mid, copies] of Map.groupBy(rows, row => row.messageId)) {
      if (seen.has(mid) || !messageId.test(mid) || copies.length !== 1) continue;
      const row = copies[0];
      const parent = byParent.get(row.parentId)!;
      let kind: Entry["kind"] | null = correspondenceKind(row, parent, buyer);
      if (!kind && participantView && parent.kind === "forward" && row.kind === "sent" &&
          emailAddress(row.sender) === row.mailbox && !systemSubject.test(row.subject.trim()) &&
          matchesUnprefixedReply(participantView.subject, participantView.quote, row.subject, row.body)) kind = "reply";
      if (!kind) continue;
      if (participantView && kind === "reply") {
        if (!directBuyerEnvelope(row.recipients, buyer, publicMailboxes())) continue;
      } else if (forTask && kind === "reply" && (directRecipients(row.recipients).length !== 1 ||
        Number((row.recipients as { bccCount?: number })?.bccCount ?? 0) !== 0)) continue;
      if (forTask && parent.kind === "forward" && kind !== "reply") continue;
      if (found.length === 80) {
        limited = true;
        break;
      }
      seen.add(mid);
      found.push({ id: row.id, parentId: parent.id, at: row.at, kind, ...evidence(row, kind),
        attachmentCount: row.attachmentCount === null ? null : Number(row.attachmentCount), href: null, parentHref: null });
      if (kind === "reply") sentMessages.set(row.id, row);
      if (kind !== "bounce") parents.push({ ...row, kind });
      const bouncedMessage = kind === "bounce" && !linkedResends.has(parent.id) && sentMessages.get(parent.id);
      if (bouncedMessage && found.length < 80) {
        const resend = await findAttachmentResend(account, bouncedMessage, row);
        if (resend && !seen.has(resend.messageId)) {
          seen.add(resend.messageId);
          linkedResends.add(parent.id);
          found.push({ id: resend.id, parentId: row.id, at: resend.at, kind: "reply", ...evidence(resend, "reply"),
            attachmentCount: 0, href: null, parentHref: null, attachmentResend: true });
          parents.push({ ...resend, kind: "reply" });
        }
      }
    }
  }
  const visible = await visibleCopies(viewer, sales, found.map(row => row.id));
  const verified = await verifiedMirrors(prisma, viewer, sales,
    found.filter(row => row.kind === "buyer" && !visible.has(row.id)).map(row => row.id));
  for (const [id, copy] of verified) visible.set(id, copy);
  const link = (id: bigint) => visible.has(id) ? `/dashboard/mail/archive?id=${visible.get(id)}` : null;
  const bounced = new Set(found.filter(row => row.kind === "bounce").map(row => row.parentId));
  return {
    entries: found.sort((first, second) => +first.at - +second.at).map(row => ({
      ...row, verifiedMirror: verified.has(row.id), visibleId: visible.get(row.id), href: link(row.id),
      parentHref: link(row.parentId), deliveryFailed: bounced.has(row.id),
    })),
    limited,
  };
}

type Task = { taskId: bigint; owner: bigint; peer: string; received: Date };
type TaskMail = NonNullable<Awaited<ReturnType<typeof readThread>>>["entries"][number] & { taskId: bigint };

export async function readTaskForwardMail(viewer: bigint, lanes: SalesBindings, tasks: Task[]) {
  const senders = [...publicMailboxes()];
  const personal = lanes.filter(lane => lane.custodianId === lane.salespersonId);
  if (!tasks.length || !senders.length || !personal.length) return [];
  const byId = new Map(tasks.map(task => [task.taskId, task]));
  const proofs = await prisma.$queryRaw<{
    taskId: bigint; operator: bigint; archiveId: bigint; owner: bigint; peer: string; sent: Date;
  }[]>`
    WITH lanes AS (${bindingRows(personal)})
    SELECT DISTINCT f.task_id taskId, f.user_id operator, f.archive_id archiveId, f.primary_user_id owner,
      t.peer, f.occurred_at sent
    FROM operator_forward_receipts f
    JOIN first_contact_tasks t ON t.id=f.task_id AND t.source_user_id=f.user_id AND t.assignee_id=f.primary_user_id
    JOIN mail_accounts op ON op.id=f.account_id AND op.user_id=f.user_id AND op.archive_generation=f.generation
      AND op.status=1 AND op.deleted_at IS NULL
    JOIN mail_folder_messages a ON a.id=f.archive_id AND a.user_id=f.user_id AND a.account_id=f.account_id
      AND a.connection_version=f.generation AND a.kind='sent'
      AND (COALESCE(a.mailbox_at,a.occurred_at)=f.occurred_at OR (f.status='historical_verified' AND a.occurred_at=f.occurred_at))
    JOIN lanes lane ON lane.salesperson=f.primary_user_id
    WHERE f.task_id IN (${Prisma.join([...byId.keys()])})
      AND f.status IN ('assigned','assigned_matter','same_matter','same_owner','historical_verified')
      AND LOWER(TRIM(op.email)) IN (${Prisma.join(senders)})
      AND EXISTS (SELECT 1 FROM mail_folder_messages reply
        WHERE reply.user_id=lane.custodian AND reply.account_id=lane.account_id AND reply.connection_version=lane.generation
          AND reply.kind='sent' AND reply.reply_header_key=CONVERT(SHA2(a.message_id,256) USING ascii) COLLATE ascii_bin
          AND BINARY TRIM(reply.recipients->>'$.inReplyTo')=BINARY a.message_id)
      AND NOT EXISTS (SELECT 1 FROM mail_folder_messages duplicate
        JOIN mail_accounts active ON active.id=duplicate.account_id AND active.user_id=duplicate.user_id
          AND active.archive_generation=duplicate.connection_version AND active.status=1 AND active.deleted_at IS NULL
        WHERE duplicate.user_id=a.user_id AND duplicate.account_id=a.account_id AND duplicate.kind='sent'
          AND duplicate.id<>a.id AND BINARY duplicate.message_id=BINARY a.message_id)`;
  const entries: TaskMail[] = [];
  for (const proof of proofs) {
    const task = byId.get(proof.taskId);
    if (!task || task.owner !== proof.owner || task.received > proof.sent ||
        emailAddress(task.peer) !== emailAddress(proof.peer)) continue;
    const thread = await readThread(viewer, lanes, {
      archiveId: String(proof.archiveId), sellerId: String(proof.owner), peer: task.peer,
    }, proof.operator, "assigned");
    if (!thread || thread.limited) continue;
    for (const row of thread.entries) entries.push({ ...row, taskId: task.taskId });
  }
  return [...Map.groupBy(entries, row => row.evidenceKey).values()].flatMap(group =>
    group.length === 1 ? group : []);
}
