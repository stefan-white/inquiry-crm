import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import { projectLocationFromOriginal, reconcileProjectLocationClaims, type ProjectLocationClaim } from "@/lib/customers/project-location-evidence";
import { digest } from "./classify";
import { readFirstContactMailSupplements, readMatterEmailAnchors } from "./first-contact";
import { emailAddress, forwarded } from "./identity";
import { buyerRequests, matterMailSignal } from "./matter-mail-signal";
export { matterMailSignal } from "./matter-mail-signal";
import { customerDeliveryFeedback, matchesDeliveryFeedback, sentDeliveryEvidence, type SentDeliveryInput, type SentDocument } from "./matter-deliveries";

type Matter = { id: bigint; assigneeId: bigint; legacyTaskId: bigint | null; contactEmail?: string | null };
type Anchor = Pick<Awaited<ReturnType<typeof readMatterEmailAnchors>>[number], "taskId" | "messageId" | "peer" | "sender" | "receivedAt">;
type Direction = "customer" | "sales" | "bounce";
type Candidate = {
  matterId: bigint; salesperson: bigint; peer: string; messageId: string; at: Date;
};
type Row = Candidate & {
  id: bigint; custodian: bigint; direction: Direction; subject: string; body: string; actor: string; parentId: string; mailbox: string;
  locationInput?: { text: string | null; html: string | null; attachments: unknown } | string | null;
  deliveryInput?: string | null;
  feedbackInput?: string | null;
};
type DeliveryFile = SentDocument & { key: string; href: string | null };
const emailId = /^<[^<>\s]+@[^<>\s]+>$/;

export async function readMatterEmailEvidence(
  viewerId: bigint, matters: Matter[], knownAnchors?: Anchor[], options?: { projectLocations?: boolean; deliveries?: boolean; feedback?: boolean },
) {
  const taskIds = matters.flatMap(matter => matter.legacyTaskId ? [matter.legacyTaskId] : []);
  const [anchors, supplements] = await Promise.all([
    knownAnchors ?? readMatterEmailAnchors(taskIds),
    readFirstContactMailSupplements({ taskIds }),
  ]);
  const matterIds = new Set(matters.map(matter => matter.id));
  const roots = new Map(anchors.map(anchor => [anchor.taskId, anchor]));
  const knownContacts = new Map(matters.map(matter => [matter.id, emailAddress(matter.contactEmail ?? "")]));
  let candidates: Candidate[] = matters.flatMap(matter => {
    const root = matter.legacyTaskId === null ? undefined : roots.get(matter.legacyTaskId);
    if (!root) return [];
    const messageId = root.messageId?.trim();
    const peer = emailAddress(root.peer);
    return messageId && emailId.test(messageId) && peer && peer === emailAddress(root.sender ?? "")
      ? [{ matterId: matter.id, salesperson: matter.assigneeId, peer, messageId, at: root.receivedAt }] : [];
  });
  const owners = new Set(candidates.map(item => item.salesperson));
  const lanes = candidates.length ? (await salesMailBindings(prisma)).filter(binding => owners.has(binding.salespersonId)) : [];
  const result: {
    matterId: bigint; archiveId: bigint; direction: Direction; at: Date;
    href: string | null; signal: ReturnType<typeof matterMailSignal>; evidenceKey: string;
    supplement?: boolean;
    viaForward?: boolean; deliveryFailed?: boolean; attachmentResend?: boolean;
    requests: ReturnType<typeof buyerRequests>;
    projectLocation?: ProjectLocationClaim; projectLocationHref?: string | null;
    deliveredFiles?: DeliveryFile[];
    feedback?: { kind: "receipt" | "resend"; file: DeliveryFile } | null;
  }[] = [];
  const identity = (row: Candidate) => JSON.stringify([String(row.matterId), row.messageId]);
  const seen = new Set(candidates.map(identity));
  const identities = new Map<string, string>();
  const feedback = new Map<string, {
    parent: string; report: NonNullable<ReturnType<typeof customerDeliveryFeedback>>;
  }>();
  for (let hop = 0; hop < 12 && candidates.length && lanes.length; hop++) {
    const input = Prisma.join(candidates.map(parent => Prisma.sql`
      SELECT ${parent.matterId} matter_id,${parent.salesperson} salesperson,${parent.peer} peer,
        ${parent.messageId} parent_mid,${digest(parent.messageId)} parent_key,${parent.at} parent_at`), " UNION ALL ");
    const rows = await prisma.$queryRaw<Row[]>`WITH parents AS (${input}), lanes AS (${bindingRows(lanes)})
      SELECT q.matter_id matterId,q.salesperson,q.peer,TRIM(a.message_id) messageId,q.parent_mid parentId,b.email mailbox,
        a.id,a.user_id custodian,LOWER(TRIM(a.sender)) actor,COALESCE(a.mailbox_at,a.occurred_at) at,
        LEFT(a.subject,500) subject,LEFT(a.text,12000) body,IF(a.kind='sent','sales','customer') direction
        ${options?.projectLocations ? Prisma.sql`,CASE WHEN a.kind='inbox'
          AND CHAR_LENGTH(COALESCE(a.text,''))<=12000 AND CHAR_LENGTH(COALESCE(a.html,''))<=48000
          THEN CAST(JSON_OBJECT('text',a.text,'html',a.html,'attachments',a.attachment_details) AS CHAR) END locationInput` : Prisma.empty}
        ${options?.deliveries || options?.feedback ? Prisma.sql`,CASE WHEN a.kind='sent' AND CHAR_LENGTH(COALESCE(a.text,''))<=12000
          AND CHAR_LENGTH(COALESCE(a.html,''))<=48000
          THEN CAST(JSON_OBJECT('text',a.text,'html',a.html,'attachments',a.attachment_details,'recipients',a.recipients) AS CHAR)
          END deliveryInput` : Prisma.empty}
        ${options?.feedback ? Prisma.sql`,CASE WHEN a.kind='inbox' AND CHAR_LENGTH(COALESCE(a.text,''))<=12000
          THEN CAST(JSON_OBJECT('text',a.text,'recipients',a.recipients) AS CHAR)
          END feedbackInput` : Prisma.empty}
      FROM parents q JOIN lanes s ON s.salesperson=q.salesperson
      JOIN mail_accounts b ON b.id=s.account_id AND b.user_id=s.custodian
        AND b.archive_generation=s.generation AND b.status=1 AND b.deleted_at IS NULL
      JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id AND a.connection_version=b.archive_generation
        AND a.reply_header_key=CONVERT(q.parent_key USING ascii) COLLATE ascii_bin
        AND BINARY TRIM(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.inReplyTo')))=BINARY q.parent_mid
        AND a.kind IN ('inbox','sent') AND COALESCE(a.mailbox_at,a.occurred_at)>=q.parent_at
        AND COALESCE(a.mailbox_at,a.occurred_at)<=UTC_TIMESTAMP(3)
      JOIN inquiry_mail_events e ON e.user_id=a.user_id AND e.account_id=a.account_id AND e.generation=a.connection_version
        AND e.archive_id=a.id AND e.occurred_at=a.occurred_at AND BINARY e.peer=BINARY q.peer
      WHERE (a.kind='sent' AND e.type='out' AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(b.email)))
        OR (a.kind='inbox' AND e.type IN ('inquiry','ask','possible','in') AND BINARY LOWER(TRIM(a.sender))=BINARY q.peer)
      ORDER BY at,(a.user_id=${viewerId}) DESC,a.id`;

    candidates = [];
    for (const [key, group] of Map.groupBy(rows, identity)) {
      const row = group[0];
      if (seen.has(key) || !emailId.test(row.messageId) || forwarded.test(row.subject) ||
        group.some(copy => copy.actor !== row.actor || copy.direction !== row.direction || copy.body !== row.body ||
          copy.parentId !== row.parentId)) continue;
      seen.add(key);
      candidates.push(row);
      const claims = options?.projectLocations ? group.flatMap(copy => {
        const source = typeof copy.locationInput === "string" ? JSON.parse(copy.locationInput) : copy.locationInput;
        if (!source) return [];
        const claim = projectLocationFromOriginal(source);
        return claim.state === "unknown" ? [] : [{ claim, copy }];
      }) : [];
      const projectLocation = reconcileProjectLocationClaims(claims.map(item => item.claim));
      const locationSource = claims[0]?.copy;
      const evidenceKey = digest(JSON.stringify([row.actor, row.messageId]));
      const expectedContact = knownContacts.get(row.matterId);
      if (options?.feedback) {
        identities.set(key, evidenceKey);
        const reports = group.map(copy => copy.feedbackInput
          ? customerDeliveryFeedback(JSON.parse(copy.feedbackInput), copy.mailbox) : null);
        const report = reports[0];
        if (row.direction === "customer" && expectedContact === row.peer &&
            report && reports.every(other => JSON.stringify(other) === JSON.stringify(report))) {
          feedback.set(evidenceKey, { parent: identity({ ...row, messageId: row.parentId }), report });
        }
      }
      const deliveryCopies = group.flatMap(copy => {
        if (!copy.deliveryInput) return [];
        const source = JSON.parse(copy.deliveryInput) as SentDeliveryInput;
        const evidence = sentDeliveryEvidence(source, row.peer);
        return evidence ? [{ copy, ...evidence }] : [];
      });
      const primaryDelivery = deliveryCopies[0];
      const deliveredFiles = primaryDelivery && (!expectedContact || expectedContact === row.peer) && deliveryCopies.every(item => item.eligible)
        ? primaryDelivery.files.flatMap(file => {
          const matched = deliveryCopies.filter(item => item.files.some(other => other.name === file.name && other.mime === file.mime));
          if (matched.length !== deliveryCopies.length) return [];
          const accessible = matched.find(item => item.copy.custodian === viewerId);
          return [{ ...file, key: digest(JSON.stringify([evidenceKey, file.name, file.mime])),
            href: accessible ? `/dashboard/mail/archive?id=${accessible.copy.id}` : null }];
        }) : [];
      result.push({
        matterId: row.matterId, archiveId: row.id, direction: row.direction, at: row.at,
        href: row.custodian === viewerId ? `/dashboard/mail/archive?id=${row.id}` : null,
        signal: matterMailSignal(row.direction, row.body),
        requests: buyerRequests(row.direction, row.body),
        evidenceKey,
        ...(deliveredFiles.length && { deliveredFiles }),
        ...(projectLocation && { projectLocation, projectLocationHref: locationSource?.custodian === viewerId
          ? `/dashboard/mail/archive?id=${locationSource.id}` : null }),
      });
    }
  }
  if (lanes.length && taskIds.length) {
    const { readTaskForwardMail } = await import("./forward-correspondence");
    const byTask = new Map(matters.flatMap(matter => matter.legacyTaskId ? [[matter.legacyTaskId, matter] as const] : []));
    const forwardMail = await readTaskForwardMail(viewerId, lanes, anchors.flatMap(root => {
      const matter = byTask.get(root.taskId);
      if (!matter || !root.messageId || !emailId.test(root.messageId) || emailAddress(root.sender ?? "") !== emailAddress(root.peer)) return [];
      return [{ taskId: root.taskId, owner: matter.assigneeId, peer: root.peer, received: root.receivedAt }];
    }));
    for (const entry of forwardMail) {
      const matter = byTask.get(entry.taskId);
      if (!matter) continue;
      result.push({
        matterId: matter.id, archiveId: entry.visibleId ?? entry.id, at: entry.at, href: entry.href,
        direction: entry.kind === "reply" ? "sales" : entry.kind === "buyer" ? "customer" : "bounce",
        viaForward: true, deliveryFailed: entry.deliveryFailed, attachmentResend: entry.attachmentResend,
        signal: entry.deliveryFailed ? null : entry.signal, evidenceKey: entry.evidenceKey, requests: entry.requests,
      });
    }
  }
  const threaded = Map.groupBy(result, row => row.evidenceKey);
  for (const mail of supplements) {
    if (!mail.matterId || !matterIds.has(mail.matterId) || !emailId.test(mail.messageId)) continue;
    const evidenceKey = digest(JSON.stringify([mail.peer, mail.messageId]));
    const href = mail.sourceUserId === viewerId ? `/dashboard/mail/archive?id=${mail.archiveId}` : null;
    const matches = threaded.get(evidenceKey);
    const sameMatter = matches?.find(row => row.matterId === mail.matterId);
    if (sameMatter) {
      sameMatter.supplement = true;
      sameMatter.href ??= href;
    } else {
      result.push({
        matterId: mail.matterId, archiveId: mail.archiveId, direction: "customer", at: mail.at,
        href, signal: matterMailSignal("customer", mail.body), evidenceKey, supplement: true,
        requests: buyerRequests("customer", mail.body),
      });
    }
  }
  const unique = [...Map.groupBy(result, row => row.evidenceKey).values()].flatMap(rows =>
    rows.length === 1 ? [rows[0]] : [],
  ).sort((left, right) => +right.at - +left.at || (left.archiveId > right.archiveId ? 1 : -1));
  if (!options?.feedback) return unique;
  const byKey = new Map(unique.map(row => [row.evidenceKey, row]));
  return unique.map(row => {
    const source = feedback.get(row.evidenceKey);
    const parentKey = source && identities.get(source.parent);
    const parent = parentKey ? byKey.get(parentKey) : null;
    const files = source && parent?.matterId === row.matterId
      ? parent.deliveredFiles?.filter(file => matchesDeliveryFeedback(file, source.report)) : null;
    return {
      ...row,
      feedback: source && files?.length === 1 ? { kind: source.report.kind, file: files[0] } : null,
    };
  });
}
