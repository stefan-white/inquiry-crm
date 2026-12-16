import { Prisma } from "@/generated/prisma/client";
import { bindingRows, customerPeers, salesMailBindings } from "@/lib/customers/sales-mail";
import { prisma } from "@/lib/prisma";
import type { TeamUserContext } from "@/lib/team-permissions";
import { evidence } from "./classify";
import { forwarded, publicMailboxes } from "./identity";
import { dailyWindow, shanghaiDay } from "./inquiry-calendar";
import { currentInbox } from "./store";
import { salesMailViews, type SalesMailView } from "./sales-mail-period";

type MailRow = {
  source: "inbox" | "archive" | "index" | "managed";
  direction: "received" | "sent";
  id: bigint;
  accountId: bigint;
  generation: number;
  messageId: string | null;
  subject: string | null;
  sender: string | null;
  toAddresses: unknown;
  ccAddresses: unknown;
  at: Date;
  customerId: bigint | null;
  customerName: string | null;
  fingerprint: string | null;
};

const addressList = (values: unknown) => Array.isArray(values)
  ? values.flatMap(value => typeof value?.address === "string" ? [value.address] : []).join("、")
  : "";

export async function readSalesMailActivity(context: TeamUserContext, options: {
  year?: string; date?: string; kind?: string; page?: string; now?: Date; history?: boolean;
} = {}) {
  const now = options.now ?? new Date();
  const view = options.kind && Object.hasOwn(salesMailViews, options.kind) ? options.kind as SalesMailView : "all";
  const window = dailyWindow(options.date, now, options.year);
  const validEnd = new Date(Math.min(+window.end, +now));
  const scope = {
    userId: context.userId, status: 1, deletedAt: null, email: context.email.trim().toLowerCase(),
  };
  const [boxes, bindings] = await Promise.all([
    prisma.mailAccount.findMany({ where: scope, select: { id: true, archiveGeneration: true, lastSyncAt: true } }),
    salesMailBindings(prisma),
  ]);
  const copies = bindings.filter(row => row.salespersonId === context.userId && row.custodianId !== context.userId);
  const personalScope = Prisma.sql`b.user_id=${context.userId} AND b.status=1 AND b.deleted_at IS NULL
    AND BINARY LOWER(TRIM(b.email))=BINARY ${scope.email}`;
  const managedScope = copies.length ? Prisma.sql`${customerPeers()}, lanes AS (${bindingRows(copies)})` : Prisma.empty;
  const managedRows = Prisma.sql`FROM lanes s JOIN peers p ON p.uid=s.salesperson
      JOIN customers c ON c.id=p.id
      JOIN inquiry_mail_events e ON e.user_id=s.custodian AND e.account_id=s.account_id AND e.generation=s.generation
        AND e.peer COLLATE utf8mb4_bin=p.peer
      JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id AND b.archive_generation=e.generation
        AND b.status=1 AND b.deleted_at IS NULL AND BINARY LOWER(TRIM(b.email))=BINARY ${scope.email}`;
  const inboxRows = Prisma.sql`FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
      WHERE ${personalScope} AND ${Prisma.raw(currentInbox)}`;
  const archiveRows = Prisma.sql`FROM mail_folder_messages a JOIN mail_accounts b ON b.id=a.account_id AND b.user_id=a.user_id
        AND b.archive_generation=a.connection_version
      WHERE ${personalScope} AND a.kind IN ('inbox','sent')`;
  const indexRows = Prisma.sql`FROM inquiry_mail_events e JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id
        AND b.archive_generation=e.generation
      LEFT JOIN mail_folder_messages a ON a.id=e.archive_id AND a.user_id=e.user_id AND a.account_id=e.account_id
        AND a.connection_version=e.generation AND a.occurred_at=e.occurred_at AND a.kind='sent'
      WHERE ${personalScope} AND e.type='out'`;
  const communicationTypes = Prisma.sql`e.type IN ('inquiry','ask','possible','in','out')`;
  type FirstMail = { earliest: Date | null }[];
  const [inbox, archive, sentIndex, managed, firstInbox, firstArchive, firstIndex, firstManaged] = await Promise.all([
    boxes.length ? prisma.$queryRaw<MailRow[]>`
      SELECT 'inbox' AS source,'received' AS direction,m.id,b.id AS accountId,b.archive_generation AS generation,
        m.message_id AS messageId,m.subject,LOWER(TRIM(m.from_address)) AS sender,NULL AS toAddresses,NULL AS ccAddresses,
        m.received_at AS at,NULL AS customerId,NULL AS customerName,NULL AS fingerprint
      ${inboxRows} AND m.received_at>=${window.start} AND m.received_at<${validEnd}
      ORDER BY m.received_at DESC,m.id DESC` : [],
    boxes.length ? prisma.$queryRaw<MailRow[]>`
      SELECT 'archive' AS source,IF(a.kind='sent','sent','received') AS direction,a.id,b.id AS accountId,
        b.archive_generation AS generation,a.message_id AS messageId,LEFT(a.subject,1000) AS subject,
        LOWER(TRIM(a.sender)) AS sender,JSON_EXTRACT(a.recipients,'$.to') AS toAddresses,
        JSON_EXTRACT(a.recipients,'$.cc') AS ccAddresses,
        a.occurred_at AS at,NULL AS customerId,NULL AS customerName,NULL AS fingerprint
      ${archiveRows} AND a.occurred_at>=${window.start} AND a.occurred_at<${validEnd}
      ORDER BY a.occurred_at DESC,a.id DESC` : [],
    boxes.length ? prisma.$queryRaw<MailRow[]>`
      SELECT 'index' AS source,'sent' AS direction,e.id,b.id AS accountId,e.generation,
        a.message_id AS messageId,e.subject,NULL AS sender,JSON_ARRAY(JSON_OBJECT('address',e.peer)) AS toAddresses,
        NULL AS ccAddresses,e.occurred_at AS at,NULL AS customerId,NULL AS customerName,e.fingerprint
      ${indexRows} AND e.occurred_at>=${window.start} AND e.occurred_at<${validEnd}
      ORDER BY e.occurred_at DESC,e.id DESC` : [],
    copies.length ? prisma.$queryRaw<MailRow[]>`${managedScope}
      SELECT 'managed' AS source,IF(e.type='out','sent','received') AS direction,e.id,e.account_id AS accountId,
        e.generation,a.message_id AS messageId,NULL AS subject,NULL AS sender,NULL AS toAddresses,NULL AS ccAddresses,
        e.occurred_at AS at,c.id AS customerId,c.customer_name AS customerName,e.fingerprint
      ${managedRows}
      LEFT JOIN mail_folder_messages a ON a.id=e.archive_id AND a.user_id=e.user_id AND a.account_id=e.account_id
        AND a.connection_version=e.generation AND a.occurred_at=e.occurred_at
      WHERE ${communicationTypes} AND e.occurred_at>=${window.start} AND e.occurred_at<${validEnd}
      ORDER BY e.occurred_at DESC,e.id DESC` : [],
    options.history && boxes.length ? prisma.$queryRaw<FirstMail>`SELECT MIN(m.received_at) earliest ${inboxRows}` : [],
    options.history && boxes.length ? prisma.$queryRaw<FirstMail>`SELECT MIN(a.occurred_at) earliest ${archiveRows}` : [],
    options.history && boxes.length ? prisma.$queryRaw<FirstMail>`SELECT MIN(e.occurred_at) earliest ${indexRows}` : [],
    options.history && copies.length ? prisma.$queryRaw<FirstMail>`${managedScope}
      SELECT MIN(e.occurred_at) earliest ${managedRows} WHERE ${communicationTypes}` : [],
  ]);
  const publicSenders = publicMailboxes();
  const seenMessages = new Set<string>();
  const seenEvents = new Set<string>();
  const counts = { all: 0, received: 0, sent: 0, forwarded: 0, managed: 0 };
  let sentWithoutOriginal = 0;
  const entries = [...inbox, ...archive, ...sentIndex, ...managed].flatMap(row => {
    const messageId = row.messageId?.trim();
    const key = messageId ? `${row.direction}/${messageId}` : null;
    const fingerprint = row.source === "archive" && row.direction === "sent" && row.messageId && row.sender
      ? evidence({ id: row.accountId, userId: context.userId, archiveGeneration: row.generation, email: scope.email }, {
          kind: "sent", sender: row.sender, subject: row.subject ?? "", messageId: row.messageId, occurredAt: row.at,
          recipients: { to: row.toAddresses, cc: row.ccAddresses },
        })?.fingerprint
      : row.fingerprint;
    if ((key && seenMessages.has(key)) || (fingerprint && seenEvents.has(fingerprint))) return [];
    if (key) seenMessages.add(key);
    if (fingerprint) seenEvents.add(fingerprint);
    const isForward = row.direction === "received" && row.sender && publicSenders.has(row.sender) && row.subject && forwarded.test(row.subject);
    const kind = row.source === "managed" ? "managed" : row.direction;
    counts.all++;
    counts[kind]++;
    if (row.source === "index") sentWithoutOriginal++;
    if (isForward) counts.forwarded++;
    if (view === "forwarded" ? !isForward : view !== "all" && view !== kind) return [];
    const href = row.source === "index" ? null : row.source === "managed" ? "/dashboard/customers/" + row.customerId :
      row.source === "archive" ? "/dashboard/mail/archive?id=" + row.id + "&account=" + row.accountId :
        "/dashboard/mail/evidence?" + new URLSearchParams({
          source: "inbox", id: String(row.id), account: String(row.accountId), generation: String(row.generation),
        });
    const direction = row.direction === "sent" ? "发件" : "收件";
    return [{
      id: row.source + "/" + row.id, href, at: row.at, day: shanghaiDay(row.at),
      label: row.source === "managed" ? "运营托管 · " + direction : isForward ? "运营转发" : "本人" + direction,
      subject: row.subject || row.customerName || "无主题",
      correspondent: row.direction === "sent" ? addressList(row.toAddresses) : row.sender,
      isManaged: row.source === "managed",
    }];
  }).sort((left, right) => +right.at - +left.at || right.id.localeCompare(left.id));
  const days = window.days.map(day => ({ day, count: 0 }));
  const byDay = new Map(days.map(day => [day.day, day]));
  for (const entry of entries) {
    const day = byDay.get(entry.day);
    if (day) day.count++;
  }
  const requestedDay = options.date === window.selected ? window.selected : undefined;
  const date = requestedDay ?? entries[0]?.day ?? window.selected;
  const wholePeriod = options.date === "all";
  const filtered = wholePeriod ? entries : entries.filter(row => row.day === date);
  const size = 20;
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const page = Math.min(pages, Math.max(1, Number.parseInt(options.page || "", 10) || 1));
  const firstYear = Number(shanghaiDay(new Date(Math.min(+window.start,
    ...[firstInbox, firstArchive, firstIndex, firstManaged].flatMap(rows => rows[0]?.earliest ? [+rows[0].earliest] : [])))).slice(0, 4));
  const currentYear = Number(window.today.slice(0, 4));
  return {
    view, date, wholePeriod, page, pages, counts, sentWithoutOriginal, days, today: window.today, year: window.year,
    hasMailbox: boxes.length > 0, lastSyncAt: boxes.map(box => box.lastSyncAt)
      .filter((stamp): stamp is Date => stamp !== null).sort((left, right) => +right - +left)[0] ?? null,
    years: Array.from({ length: currentYear - Math.max(2000, firstYear) + 1 }, (_, index) => String(currentYear - index)),
    total: filtered.length, rows: filtered.slice((page - 1) * size, page * size),
  };
}
