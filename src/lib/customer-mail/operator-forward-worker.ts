import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getTeamUserContext } from "@/lib/team-permissions";
import { matchCustomerAddresses } from "@/lib/customers/address-book";
import { readMorningInquiries, type Inquiry } from "./daily";
import { assignVerifiedForward } from "./first-contact";
import { digest } from "./classify";
import { canReceiveSalesHandoff, emailAddress, publicMailboxes } from "./identity";
import { forwardRecipientRoles, isForwardOriginal, matchOperatorForwards } from "./operator-forwards";

type Account = { id: bigint; userId: bigint; email: string; archiveGeneration: number };

async function forwardAccounts(): Promise<Account[]> {
  const addresses = [...publicMailboxes()];
  if (!addresses.length) return [];
  const rows = await prisma.$queryRaw<(Omit<Account, "archiveGeneration"> & { archiveGeneration: bigint })[]>`
    SELECT b.id,b.user_id userId,LOWER(TRIM(b.email)) email,b.archive_generation archiveGeneration
    FROM collection_plans p JOIN mail_accounts b ON b.id=p.account_id AND b.user_id=p.user_id
      AND b.connection_version=p.connection_version AND b.status=1 AND b.deleted_at IS NULL
    JOIN users u ON u.id=b.user_id AND u.role='user' AND u.team_role IN ('owner','admin') AND u.status=1 AND u.deleted_at IS NULL
    WHERE p.enabled=TRUE AND LOWER(TRIM(b.email)) IN (${Prisma.join(addresses)}) ORDER BY b.id`;
  return rows.map(account => ({ ...account, archiveGeneration: Number(account.archiveGeneration) }));
}

export async function startOperatorForwardTracking(now = new Date()) {
  const accounts = await forwardAccounts();
  if (!accounts.length) return;
  await prisma.operatorForwardCursor.createMany({
    data: accounts.map(account => ({
      accountId: account.id, generation: account.archiveGeneration, activatedAt: now,
    })),
    skipDuplicates: true,
  });
}

const forwardFields = {
  id: true, messageId: true, sender: true, subject: true, text: true, html: true,
  recipients: true, occurredAt: true, mailboxAt: true,
} as const;

async function readNewSent(account: Account, activatedAt: Date, after: bigint, until: Date) {
  return prisma.mailFolderMessage.findMany({
    where: {
      id: { gt: after }, userId: account.userId, accountId: account.id, version: account.archiveGeneration,
      sender: account.email, kind: "sent", mailboxAt: { gte: activatedAt, lte: until },
    },
    orderBy: { id: "asc" },
    take: 50,
    select: forwardFields,
  });
}

type Forward = Awaited<ReturnType<typeof readNewSent>>[number];

const delays = [1, 4, 15, 60, 240, 720];
function retryDue(account: Account, now: Date) {
  return {
    userId: account.userId, accountId: account.id, generation: account.archiveGeneration,
    status: { in: ["original_pending", "task_pending"] }, retryAt: { lte: now },
    taskId: null, matterId: null, primaryUserId: { not: null }, forwardDigest: { not: null },
  };
}

function stamp(mail: Forward) {
  return digest(JSON.stringify([mail.messageId, mail.sender, mail.subject, mail.recipients,
    mail.text, mail.html, mail.occurredAt, mail.mailboxAt]));
}

async function registerBatch(account: Account, after: bigint, last: bigint | undefined, originals: Forward[],
  inquiries: Inquiry[] | undefined, now: Date, historical=false) {
  return prisma.$transaction(async tx => {
    const [current] = await tx.$queryRaw<{ id: bigint }[]>`
      SELECT b.id FROM mail_accounts b JOIN collection_plans p ON p.account_id=b.id AND p.user_id=b.user_id
        AND p.enabled=TRUE AND p.connection_version=b.connection_version
      JOIN users u ON u.id=b.user_id AND u.role='user' AND u.team_role IN ('owner','admin') AND u.status=1 AND u.deleted_at IS NULL
      WHERE b.id=${account.id} AND b.user_id=${account.userId} AND b.archive_generation=${account.archiveGeneration}
        AND b.status=1 AND b.deleted_at IS NULL AND BINARY LOWER(TRIM(b.email))=BINARY ${account.email}
      FOR UPDATE`;
    if (!current) return 0;
    if (last !== undefined) {
      const advanced = await tx.operatorForwardCursor.updateMany({
        where: { accountId: account.id, generation: account.archiveGeneration, afterArchiveId: after },
        data: { afterArchiveId: last },
      });
      if (!advanced.count) return 0;
    }

    if (!inquiries) return 0;
    // Re-read under the account lock. A concurrent collector may already have resolved this batch.
    const due = historical ? [] : await tx.operatorForwardReceipt.findMany({
      where: retryDue(account, now), orderBy: [{ retryAt: "asc" }, { archiveId: "asc" }], take: 10,
    });
    const retries = new Map(due.map(row => [row.archiveId, row]));
    const recovered = due.length ? await tx.mailFolderMessage.findMany({
      where: { id: { in: [...retries.keys()] }, userId: account.userId, accountId: account.id,
        version: account.archiveGeneration, kind: "sent", sender: account.email },
      select: forwardFields, orderBy: { id: "asc" },
    }) : [];
    async function stop(archiveId: bigint, status: string) {
      await tx.operatorForwardReceipt.update({ where: { archiveId }, data: {
        retryAt: null, retryCount: { increment: 1 }, status,
      } });
    }
    const batch = [...originals];
    for (const previous of due) {
      const mail = recovered.find(row => row.id === previous.archiveId);
      if (!mail || stamp(mail) !== previous.forwardDigest || !isForwardOriginal(mail)) {
        await stop(previous.archiveId, "evidence_changed");
      } else batch.push(mail);
    }

    const roles = batch.map(mail => ({ mail, ...forwardRecipientRoles(mail.recipients) }));
    const addresses = [...new Set(roles.flatMap(({ primary, notified }) => [...(primary ? [primary] : []), ...notified]))];
    const users = addresses.length ? await tx.user.findMany({
      where: { email: { in: addresses }, status: 1, deletedAt: null, role: "user", teamRole: "sales" },
      select: { id: true, email: true },
    }) : [];
    const departures = await tx.salesDeparture.findMany({
      where: { userId: { in: users.map(user => user.id) }, effectiveAt: { lte: new Date() } }, select: { userId: true },
    });
    const departed = new Set(departures.map(row => row.userId));
    const active = new Map(users.filter(user => !departed.has(user.id) && canReceiveSalesHandoff(user.email))
      .map(user => [emailAddress(user.email), user.id]));
    const { matches } = matchOperatorForwards(inquiries, batch.map(mail => ({
      ...mail, occurredAt: mail.mailboxAt ?? mail.occurredAt,
    })), new Set(active.keys()));
    const byInquiry = new Map(inquiries.map(inquiry => [inquiry.key, inquiry]));
    const byForward = new Map([...matches].flatMap(([key, proofs]) => proofs.map(proof => [proof.id, byInquiry.get(key)!] as const)));
    const peers = [...new Set([...byForward.values()].map(inquiry => emailAddress(inquiry.peer)).filter(Boolean))];
    const customers = await matchCustomerAddresses(tx, peers, null);
    const matchesByPeer = new Map<string, Set<bigint>>();
    for (const customer of customers) {
      if (customer.visibility === "test") continue;
      const ids = matchesByPeer.get(customer.email) ?? new Set<bigint>();
      ids.add(customer.id);
      matchesByPeer.set(customer.email, ids);
    }

    for (const { mail, primary, notified } of roles) {
      const previous = retries.get(mail.id);
      const occurredAt = mail.mailboxAt ?? mail.occurredAt;
      const inquiry = byForward.get(String(mail.id));
      const primaryUserId = primary ? active.get(primary) : undefined;
      const requestHref = inquiry?.mailHref ?? inquiry?.href;
      if(historical) {
        if (!primaryUserId || await tx.operatorForwardReceipt.count({where:{archiveId:mail.id}})) continue;
        const original=await tx.mailFolderMessage.findFirst({where:{id:mail.id,userId:account.userId,accountId:account.id,
          version:account.archiveGeneration,kind:"sent",sender:account.email},select:forwardFields});
        if(!original || stamp(original)!==stamp(mail)) throw Error("转发原件已变化");
      }
      if (previous && previous.primaryUserId !== primaryUserId) {
        await stop(mail.id, "recipient_changed");
        continue;
      }
      if (previous?.requestHref && previous.requestHref !== requestHref) {
        await stop(mail.id, "evidence_changed");
        continue;
      }
      const notifiedUserIds = notified.flatMap(email => {
        const userId = active.get(email);
        return userId ? [String(userId)] : [];
      });
      const customerIds = inquiry && matchesByPeer.get(emailAddress(inquiry.peer));
      const customerId = customerIds && customerIds.size === 1 ? [...customerIds][0] : null;
      if (previous?.customerId && previous.customerId !== customerId) {
        await stop(mail.id, "owner_conflict");
        continue;
      }
      const result = !inquiry ? { status: "original_pending" } : !primaryUserId ? { status: "recipient_pending" } :
        await assignVerifiedForward(tx, account.userId, primaryUserId, inquiry, occurredAt);
      const retryCount = previous ? previous.retryCount + 1 : 0;
      const pending = !historical && primaryUserId && (result.status === "original_pending" || result.status === "task_pending");
      const retryAt = pending && retryCount < delays.length ? new Date(+now + delays[retryCount] * 60000) : null;
      const data = {
        status: result.status, taskId: "taskId" in result ? result.taskId ?? null : null,
        matterId: "matterId" in result ? result.matterId ?? null : null,
        customerId,
        requestHref, retryCount, retryAt,
      };
      if (previous) {
        await tx.operatorForwardReceipt.update({ where: { archiveId: mail.id }, data });
      } else await tx.operatorForwardReceipt.create({ data: {
        archiveId: mail.id, accountId: account.id, userId: account.userId, generation: account.archiveGeneration,
        primaryUserId: primaryUserId ?? null, notifiedUserIds, occurredAt,
        ...data, forwardDigest: retryAt ? stamp(mail) : null,
      } });
    }
    return originals.length;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function registerOperatorForwards(now = new Date()) {
  let registered = 0;
  const inquiries = new Map<bigint, Inquiry[]>();
  for (const account of await forwardAccounts()) {
    const cursor = await prisma.operatorForwardCursor.findUnique({
      where: { accountId_generation: { accountId: account.id, generation: account.archiveGeneration } },
    });
    if (!cursor) continue;
    const sent = await readNewSent(account, cursor.activatedAt, cursor.afterArchiveId, now);
    const last = sent.at(-1);
    const due = await prisma.operatorForwardReceipt.findFirst({ where: retryDue(account, now), select: { archiveId: true } });
    if (!last && !due) continue;
    const originals = sent.filter(isForwardOriginal);
    if ((originals.length || due) && !inquiries.has(account.userId)) {
      const context = await getTeamUserContext({ userId: String(account.userId), username: "", email: "", role: "user" });
      if (!context?.isCompanyManager) continue;
      const available = await readMorningInquiries(context, new Date(0), now, { forHandoff: true });
      if (available.state !== "ready") continue;
      inquiries.set(account.userId, available.items.filter(item => item.kind !== "转发线索" && item.mailbox && publicMailboxes().has(item.mailbox)));
    }
    registered += await registerBatch(account, cursor.afterArchiveId, last?.id, originals, inquiries.get(account.userId), now);
  }
  return registered;
}

// Explicit one-off recovery of operator-reviewed pre-activation forwards. Never move the live cursor.
export async function recoverForwards(owner:bigint, ids:bigint[]) {
  const ctx=await getTeamUserContext({userId:String(owner),username:"",email:"",role:"user"});
  if(!ctx?.isCompanyManager) throw Error("运营用户不可用");
  const now=new Date();
  const data=await readMorningInquiries(ctx,new Date(0),now,{forHandoff:true});
  if(data.state!=="ready") throw Error("归档未就绪");
  const items=data.items.filter(i=>i.kind!=="转发线索" && i.mailbox && publicMailboxes().has(i.mailbox));
  for(const account of await forwardAccounts()){
    if(account.userId!==owner) continue;
    const cursor=await prisma.operatorForwardCursor.findUnique({where:{accountId_generation:{
      accountId:account.id,generation:account.archiveGeneration}}});
    if(!cursor) continue;
    const originals=await prisma.mailFolderMessage.findMany({where:{id:{in:ids},accountId:account.id,userId:owner,
      version:account.archiveGeneration,kind:"sent",sender:account.email,occurredAt:{lt:cursor.activatedAt}},
      select:forwardFields});
    const batch=originals.filter(m=>isForwardOriginal(m) && (!m.mailboxAt || m.mailboxAt<cursor.activatedAt));
    if(batch.length) await registerBatch(account,cursor.afterArchiveId,undefined,batch,items,now,true);
  }
}
