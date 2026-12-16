import { matchCustomerAddresses } from "@/lib/customers/address-book";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { TeamUserContext } from "@/lib/team-permissions";
import { evidence as classifyArchive } from "./classify";
import { readMorningInquiries } from "./daily";
import { readVerifiedForwardThread } from "./forward-correspondence";
import { automaticPeer, emailAddress, forwarded, ownerIdentity, salesChannelPolicy } from "./identity";
import { isPlatformInquiry } from "./inquiry-channel";
import { readOperatorForwards } from "./operator-forwards";
import { operationsAccess } from "./query";

type Evidence = {
  peer: string;
  sellerId: bigint;
  at: Date;
  kind: "forward" | "reply";
  href: string | null;
  requestHref?: string;
  threadId?: string;
};

type UnresolvedTransfer = {
  requestHref: string;
  subject: string;
  peer: string;
  proofs: { id: string; at: string; reason: "historical" | "unmatched" | "multiple" }[];
};

type SalesBindings = Awaited<ReturnType<typeof salesMailBindings>>;
type VerifiedForward = { archiveId: string; sellerId: string; peer: string };

async function readReplyEvidence(viewerId: bigint, lanes: SalesBindings, end: Date): Promise<Evidence[]> {
  if (!lanes.length) return [];
  const originals = await prisma.$queryRaw<{
    sellerId: bigint; at: Date; archiveId: bigint; custodian: bigint; accountId: bigint; generation: number;
    mailbox: string; subject: string; messageId: string; recipients: string;
    parentSender: string; parentSubject: string; parentText: string; parentHtml: string; parentAt: Date; parentId: string;
  }[]>`
    WITH lanes AS (${bindingRows(lanes)})
    SELECT s.salesperson sellerId,COALESCE(a.mailbox_at,a.occurred_at) at,a.id archiveId,a.user_id custodian,
      b.id accountId,b.archive_generation generation,b.email mailbox,a.subject,a.message_id messageId,
      CAST(a.recipients AS CHAR) recipients,r.sender parentSender,r.subject parentSubject,LEFT(r.text,14000) parentText,
      LEFT(r.html,48000) parentHtml,r.occurred_at parentAt,r.message_id parentId
    FROM lanes s
    JOIN mail_accounts b ON b.id=s.account_id AND b.user_id=s.custodian AND b.archive_generation=s.generation
      AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_folder_messages r ON r.account_id=b.id AND r.user_id=b.user_id AND r.connection_version=s.generation
      AND r.kind='inbox' AND r.message_id REGEXP '^<[^<>[:space:]]+@[^<>[:space:]]+>$'
    JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id AND a.connection_version=s.generation
      AND a.kind='sent' AND a.reply_header_key=CONVERT(SHA2(r.message_id,256) USING ascii) COLLATE ascii_bin
      AND BINARY TRIM(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.inReplyTo')))=BINARY r.message_id
      AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(b.email))
    WHERE COALESCE(a.mailbox_at,a.occurred_at)<=${end}
      AND COALESCE(r.mailbox_at,r.occurred_at)<=COALESCE(a.mailbox_at,a.occurred_at)
      AND EXISTS (
        SELECT 1 FROM JSON_TABLE(a.recipients,'$.to[*]' COLUMNS (address VARCHAR(255) PATH '$.address')) recipient
        WHERE BINARY LOWER(TRIM(recipient.address))=BINARY LOWER(TRIM(r.sender))
      )`;
  return originals.flatMap(row => {
    if (forwarded.test(row.subject)) return [];
    const peer = emailAddress(row.parentSender);
    if (!peer || automaticPeer(peer)) return [];
    const mailbox = { id: row.accountId, userId: row.custodian, archiveGeneration: Number(row.generation), email: row.mailbox };
    const parent = classifyArchive(mailbox, {
      kind: "inbox", sender: peer, subject: row.parentSubject, text: row.parentText, html: row.parentHtml,
      messageId: row.parentId, occurredAt: row.parentAt,
    });
    const reply = classifyArchive(mailbox, {
      kind: "sent", sender: row.mailbox, subject: row.subject, recipients: JSON.parse(row.recipients),
      messageId: row.messageId, occurredAt: row.at,
    });
    if (!parent || !["inquiry", "ask", "possible", "in"].includes(parent.type) || parent.peer !== peer ||
        reply?.type !== "out" || reply.peer !== peer) return [];
    return [{ peer, sellerId: row.sellerId, at: row.at, kind: "reply",
      href: row.custodian === viewerId ? `/dashboard/mail/archive?id=${row.archiveId}` : null }];
  });
}

async function readForwardReplyEvidence(
  viewerId: bigint, lanes: SalesBindings, forwards: VerifiedForward[], end: Date,
): Promise<Evidence[]> {
  if (!lanes.length || !forwards.length) return [];
  const replies = await prisma.$queryRaw<{
    peer: string; sellerId: bigint; visibleId: bigint | null; at: Date; subject: string;
  }[]>(Prisma.sql`
    WITH lanes AS (${bindingRows(lanes)}), verified AS (
      SELECT * FROM JSON_TABLE(${JSON.stringify(forwards)}, '$[*]' COLUMNS (
        archiveId BIGINT PATH '$.archiveId', sellerId BIGINT PATH '$.sellerId', peer VARCHAR(255) PATH '$.peer'
      )) proof
    )
    SELECT v.peer,v.sellerId,IF(a.user_id=${viewerId},a.id,visible.id) visibleId,
      COALESCE(a.mailbox_at,a.occurred_at) at,a.subject
    FROM verified v
    JOIN mail_folder_messages f ON f.id=v.archiveId AND f.user_id=${viewerId} AND f.kind='sent'
      AND f.message_id REGEXP '^<[^<>[:space:]]+@[^<>[:space:]]+>$'
    JOIN mail_accounts source ON source.id=f.account_id AND source.user_id=f.user_id
      AND source.archive_generation=f.connection_version AND source.deleted_at IS NULL AND source.status=1
      AND BINARY LOWER(TRIM(f.sender))=BINARY LOWER(TRIM(source.email))
    JOIN lanes s ON s.salesperson=v.sellerId
    JOIN mail_accounts b ON b.id=s.account_id AND b.user_id=s.custodian
      AND b.archive_generation=s.generation AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_folder_messages r ON r.account_id=b.id AND r.user_id=b.user_id AND r.connection_version=s.generation
      AND r.kind='inbox' AND r.occurred_at=f.occurred_at AND BINARY r.message_id=BINARY f.message_id
      AND BINARY LOWER(TRIM(r.sender))=BINARY LOWER(TRIM(f.sender)) AND BINARY r.subject=BINARY f.subject
    JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id AND a.connection_version=s.generation
      AND a.kind='sent' AND a.reply_header_key=CONVERT(SHA2(r.message_id,256) USING ascii) COLLATE ascii_bin
      AND BINARY TRIM(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.inReplyTo')))=BINARY r.message_id
      AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(b.email))
    LEFT JOIN lanes owned ON owned.salesperson=s.salesperson AND owned.custodian=${viewerId}
    LEFT JOIN mail_accounts reader ON reader.id=owned.account_id AND reader.user_id=owned.custodian
      AND reader.archive_generation=owned.generation AND reader.deleted_at IS NULL AND reader.status=1
    LEFT JOIN mail_folder_messages visible ON visible.account_id=reader.id AND visible.user_id=reader.user_id
      AND visible.connection_version=reader.archive_generation AND visible.kind='sent'
      AND visible.occurred_at=a.occurred_at AND BINARY visible.message_id=BINARY a.message_id
      AND BINARY visible.sender=BINARY a.sender AND BINARY visible.subject=BINARY a.subject
      AND BINARY visible.text=BINARY a.text AND BINARY visible.html=BINARY a.html
      AND visible.recipients->'$.to' <=> a.recipients->'$.to'
      AND visible.recipients->'$.cc' <=> a.recipients->'$.cc'
    WHERE COALESCE(a.mailbox_at,a.occurred_at) BETWEEN COALESCE(r.mailbox_at,r.occurred_at) AND ${end}
      AND a.message_id REGEXP '^<[^<>[:space:]]+@[^<>[:space:]]+>$'
      AND EXISTS (
        SELECT 1 FROM JSON_TABLE(a.recipients,'$.to[*]' COLUMNS (address VARCHAR(255) PATH '$.address')) recipient
        WHERE BINARY LOWER(TRIM(recipient.address))=BINARY v.peer
      )`);
  return replies.flatMap(row => /^\s*(?:re|aw|sv|ynt|回复|答复)\s*[:：]/i.test(row.subject) ? [{
    peer: row.peer, sellerId: row.sellerId, at: row.at, kind: "reply",
    href: row.visibleId ? `/dashboard/mail/archive?id=${row.visibleId}` : null,
  }] : []);
}

export async function readOwnershipReview(context: TeamUserContext, now = new Date(), forwardId?: string) {
  const scope = await operationsAccess(context);
  if (!scope) return null;
  const [mail, lanes] = await Promise.all([
    readMorningInquiries(context, new Date(0), now, { forHandoff: true }),
    salesMailBindings(prisma),
  ]);
  const publicMail = mail.items.flatMap(item => {
    const original = item.mailHref ?? item.href;
    return item.kind !== "转发线索" && !isPlatformInquiry(item) && original.startsWith("/dashboard/mail/") &&
      item.mailbox && scope.own.some(box => box.email === item.mailbox) ? [{ ...item, mailHref: original }] : [];
  });
  const [forwards, evidence] = await Promise.all([
    readOperatorForwards(context.userId, scope.own, scope.laneOwners, publicMail, new Date(0), now,
      { requireOriginalForward: true }),
    readReplyEvidence(context.userId, lanes, now),
  ]);
  const verifiedForwards: VerifiedForward[] = [];
  const unresolved: UnresolvedTransfer[] = [];
  const internal = ownerIdentity(scope.own);
  const historical = salesChannelPolicy([]).historical;
  for (const inquiry of publicMail) {
    const peer = emailAddress(inquiry.peer);
    const pending: UnresolvedTransfer["proofs"] = [];
    for (const proof of forwards.matches.get(inquiry.key) ?? []) {
      const seller = proof.primary && proof.people.includes(proof.primary) && scope.laneOwners.get(proof.primary);
      if (seller) {
        const mayTrace = peer && !automaticPeer(peer) && peer !== proof.primary;
        evidence.push({
          peer: inquiry.peer, sellerId: BigInt(seller), at: new Date(proof.at), kind: "forward",
          href: `/dashboard/mail/archive?id=${proof.id}`, requestHref: inquiry.mailHref,
          ...(mayTrace && { threadId: proof.id }),
        });
        if (mayTrace) {
          verifiedForwards.push({ archiveId: proof.id, sellerId: seller, peer });
        }
      }
      else if (peer && !automaticPeer(peer) && inquiry.kind === "邮件询盘" && inquiry.source === "客户直接来信") {
        if (proof.primary && proof.primary !== peer && !forwards.publicBoxes.has(proof.primary) &&
            !automaticPeer(proof.primary) && (internal.address(proof.primary) || historical.has(proof.primary)))
          pending.push({ id: proof.id, at: proof.at, reason: historical.has(proof.primary) ? "historical" : "unmatched" });
        else if (!proof.primary && proof.people.length)
          pending.push({ id: proof.id, at: proof.at, reason: "multiple" });
      }
    }
    if (pending.length) {
      const proofs = [...new Map(pending.map(proof => [proof.id, proof])).values()].sort((first, second) => second.at.localeCompare(first.at));
      unresolved.push({ peer, subject: inquiry.originalSubject || inquiry.title, requestHref: inquiry.mailHref, proofs });
    }
  }
  evidence.push(...await readForwardReplyEvidence(context.userId, lanes, verifiedForwards, now));
  const byPeer = Map.groupBy(evidence.filter(row => emailAddress(row.peer) && !automaticPeer(row.peer)), row => emailAddress(row.peer));
  const matches = await matchCustomerAddresses(prisma, [...new Set([...byPeer.keys(), ...unresolved.map(row => row.peer)])], null);
  const grouped = new Map<bigint, { title: string; ownerId: bigint; mail: Evidence[] }>();
  const ambiguous: { peer: string; customers: { id: bigint; title: string }[] }[] = [];
  const uniqueByPeer = new Map<string, { id: bigint; title: string }>();
  for (const [peer, customers] of Map.groupBy(matches.filter(row => row.visibility !== "test"), row => row.email)) {
    if (new Set(customers.map(row => row.id)).size !== 1) {
      ambiguous.push({ peer, customers: customers.map(({ id, title }) => ({ id, title })) });
      continue;
    }
    const customer = customers[0];
    if (customer.visibility !== "private") continue;
    uniqueByPeer.set(peer, { id: customer.id, title: customer.title });
    const mail = byPeer.get(peer);
    if (!mail?.length) continue;
    const group = grouped.get(customer.id) ?? { title: customer.title, ownerId: customer.owner, mail: [] };
    group.mail.push(...mail);
    grouped.set(customer.id, group);
  }
  const people = [...new Set([...grouped.values()].flatMap(row => [row.ownerId, ...row.mail.map(proof => proof.sellerId)]))];
  const [users, handoffs] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: people } }, select: { id: true, nickname: true, username: true } }),
    prisma.dossierHandoff.findMany({
      where: { customerId: { in: [...grouped.keys()] }, supersededAt: null, acceptedAt: { lte: now } },
      select: { customerId: true, ownerId: true, acceptedAt: true },
      orderBy: [{ acceptedAt: "desc" }, { id: "desc" }],
    }),
  ]);
  const names = new Map(users.map(user => [user.id, user.nickname || user.username]));
  const byCustomer = Map.groupBy(handoffs, handoff => handoff.customerId);
  const rows = [...grouped].flatMap(([customerId, group]) => {
    const accepted = byCustomer.get(customerId)?.find(handoff => handoff.ownerId === group.ownerId)?.acceptedAt;
    const distinct = new Map<string, Evidence>();
    for (const proof of group.mail.sort((first, second) => +second.at - +first.at || Number(!first.href) - Number(!second.href))) {
      const key = `${proof.sellerId}/${proof.kind}`;
      if (!distinct.has(key)) distinct.set(key, proof);
    }
    const latest = [...distinct.values()].map(proof => ({
      ...proof, seller: names.get(proof.sellerId) ?? `人员 #${proof.sellerId}`,
      beforeHandoff: !!accepted && proof.at <= accepted,
    }));
    if (!latest.length) return [];
    const conflict = latest.some(proof => !proof.beforeHandoff && proof.sellerId !== group.ownerId);
    return [{
      id: customerId, title: group.title, owner: names.get(group.ownerId) ?? `人员 #${group.ownerId}`, conflict,
      latestAt: latest[0].at, evidence: latest, accepted,
    }];
  }).sort((first, second) => +second.latestAt - +first.latestAt || first.title.localeCompare(second.title, "zh-CN"));
  const unresolvedForwards = unresolved.map(({ peer, ...row }) => ({ ...row, customer: uniqueByPeer.get(peer) ?? null }))
    .sort((first, second) => second.proofs[0].at.localeCompare(first.proofs[0].at) || first.requestHref.localeCompare(second.requestHref));
  const requested = new Map(verifiedForwards.filter(proof => proof.archiveId === forwardId)
    .map(proof => [JSON.stringify([proof.sellerId, proof.peer]), proof]));
  const [selected] = requested.values();
  const selectedCustomer = selected && uniqueByPeer.get(selected.peer);
  const thread = requested.size === 1 && selectedCustomer
    ? await readVerifiedForwardThread(context.userId, lanes, selected)
    : null;
  return { rows, unresolvedForwards, ambiguous: ambiguous.sort((first, second) => first.peer.localeCompare(second.peer)),
    mailState: mail.state, thread: thread && selectedCustomer ? { ...thread, customer: selectedCustomer.title } : null };
}
