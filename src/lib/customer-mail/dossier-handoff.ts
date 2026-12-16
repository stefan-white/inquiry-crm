import { matchCustomerAddresses } from "../customers/address-book";
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "../prisma";
import { type TeamUserContext } from "../team-permissions";
import { createRegisteredCustomer } from "../customers/create";
import { createCustomerActivity } from "../customers/timeline";
import {
  emailAddress,
  canReceiveSalesHandoff,
  automaticPeer,
  ownerIdentity,
} from "./identity";
import { operationsAccess, proofLink, readMailTimeline } from "./query";
import { operationsStore, setting } from "./store";
import type { Dossier } from "./types";

export class HandoffConflict extends Error {}
type Db = Prisma.TransactionClient;
type Scope = NonNullable<Awaited<ReturnType<typeof operationsAccess>>>;
export type HandoffInput = {
  dossierId: string;
  stamp: string;
  customerId: string | null;
  previousOwner: string | null;
  previousReceipt: string | null;
  target: string;
  operationKey: string;
};

export function dossierStamp(dossier: Dossier) {
  const members = [...new Set(dossier.peers.map(emailAddress))].sort();
  const proof = dossier.intake?.proof;
  const sources = proof?.refs
    .map((r) => [r.source, r.box, r.id].join("/"))
    .sort();
  return createHash("sha256")
    .update(JSON.stringify([members, proof?.at, sources]))
    .digest("hex");
}

function handoffSource(scope: Scope, id: string) {
  const store = operationsStore(true);
  if (!store) return null;
  try {
    store.exec("BEGIN");
    if (setting(store, "ready") !== scope.stamp) return null;
    const row = store
      .prepare(
        "SELECT d.summary FROM dossiers d JOIN work w ON w.bucket=d.bucket WHERE d.id=? AND w.status='completed'",
      )
      .get(id);
    if (!row) return null;
    const dossier = JSON.parse(String(row.summary)) as Dossier;
    if (
      !dossier.intake ||
      !dossier.peers.length ||
      !proofLink(dossier.intake.proof, scope.own)
    )
      return null;
    const peers = [...new Set(dossier.peers.map(emailAddress))].sort();
    const internal = ownerIdentity(scope.own);
    if (
      peers.some(
        (peer) =>
          !peer ||
          peer.length > 128 ||
          automaticPeer(peer) ||
          internal.address(peer),
      )
    )
      return null;
    return { dossier, peers, stamp: dossierStamp(dossier) };
  } finally {
    store.close();
  }
}

async function matches(db: Db, peers: string[]) {
  const rows = await matchCustomerAddresses(db, peers, null);
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

const lastReceipt = (db: Db, actor: bigint, dossierId: string) =>
  db.dossierHandoff.findFirst({
    where: { sourceUserId: actor, dossierId },
    orderBy: { id: "desc" },
  });

export async function prepareHandoff(
  context: TeamUserContext,
  dossierId: string,
  mailPage?: string,
  followPage?: string,
) {
  const scope = await operationsAccess(context);
  const source = scope && handoffSource(scope, dossierId);
  if (!scope || !source) return null;
  const [customers, last, sales] = await Promise.all([
    matches(prisma, source.peers),
    lastReceipt(prisma, context.userId, dossierId),
    prisma.user.findMany({
      where: { deletedAt: null, status: 1, role: "user", teamRole: "sales" },
      select: { id: true, username: true, nickname: true, email: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const customer = customers.length === 1 ? customers[0] : null;
  const currentOwner =
    customer &&
    (await prisma.user.findUnique({
      where: { id: customer.owner },
      select: { username: true, nickname: true },
    }));
  const d = source.dossier;
  const timeline = readMailTimeline(scope, [dossierId], mailPage, "handoff");
  const registered = customer?.visibility === "private" ? customer.id : null;
  const where = { customerId: registered ?? BigInt(0), deletedAt: null };
  const total = registered ? await prisma.followupRecord.count({ where }) : 0;
  const pages = Math.max(1, Math.ceil(total / 10));
  const page = Math.min(pages, Math.max(1, parseInt(followPage || "", 10) || 1));
  const [profile, contacts, followups] = registered ? await Promise.all([
    prisma.customer.findFirst({ where: { id: registered, deletedAt: null }, select: {
      companyName: true, contactName: true, email: true, phone: true, whatsapp: true, website: true,
      country: true, city: true, sourceChannel: true, interestedProduct: true, followupStatus: true,
      nextAction: true, nextFollowupAt: true, remark: true,
    } }),
    prisma.customerContact.findMany({ where: { customerId: registered, deletedAt: null },
      select: { name: true, position: true, email: true, phone: true, whatsapp: true },
      orderBy: [{ isPrimary: "desc" }, { id: "asc" }] }),
    prisma.followupRecord.findMany({ where, skip: (page - 1) * 10,
      select: { id: true, followupAt: true, followupMethod: true, content: true, customerFeedback: true, followupResult: true, nextFollowupAt: true },
      orderBy: [{ followupAt: "desc" }, { id: "desc" }], take: 10 }),
  ]) : [null, [], []];

  return {
    profile, contacts, followups, timeline, followPage: { page, pages, total },
    mailContacts: d.contacts,
    identifiedCompany: d.organization.companyVerified ? d.organization.name : null,
    intakeAt: d.intake!.proof.at,
    dossierId,
    stamp: source.stamp,
    previousReceipt: last?.id.toString() ?? null,
    customerId: customer?.id.toString() ?? null,
    previousOwner: customer?.owner.toString() ?? null,
    ownerName: currentOwner?.nickname || currentOwner?.username,
    title: customer?.title || d.organization.name || source.peers[0],
    peers: source.peers,
    need: d.intake?.project || d.business.need || "",
    historical: d.business.historical,
    original: proofLink(d.intake!.proof, scope.own)!,
    completed: !!(
      customer &&
      last &&
      !last.supersededAt &&
      last.customerId === customer.id &&
      last.ownerId === customer.owner &&
      last.identityStamp === source.stamp
    ),
    ambiguous: customers.length > 1,
    nonAssignableCustomer: !!customer && customer.visibility !== "private",
    candidates: customers.map((c) => ({ id: String(c.id), title: c.title })),
    sales: sales
      .filter((u) => canReceiveSalesHandoff(u.email))
      .map((u) => ({ id: String(u.id), name: u.nickname || u.username })),
  };
}

export async function assignDossier(
  context: TeamUserContext,
  input: HandoffInput,
) {
  const actor = context.userId;
  const scope = await operationsAccess(context);
  if (!scope) throw new HandoffConflict("请使用有权查看原件的运营用户");
  return prisma.$transaction(
    async (tx) => {
      const prior = await tx.dossierHandoff.findUnique({
        where: { operationKey: input.operationKey },
      });
      if (prior) {
        if (
          prior.sourceUserId !== actor ||
          prior.dossierId !== input.dossierId ||
          prior.identityStamp !== input.stamp ||
          String(prior.ownerId) !== input.target ||
          (prior.createdCustomer
            ? input.customerId !== null
            : String(prior.customerId) !== input.customerId) ||
          (prior.previousOwnerId?.toString() ?? null) !== input.previousOwner
        )
          throw new HandoffConflict("该操作编号已用于另一笔交接");
        return String(prior.customerId);
      }
      const source = handoffSource(scope, input.dossierId);
      const latest = await lastReceipt(tx, actor, input.dossierId);
      if (
        !source ||
        source.stamp !== input.stamp ||
        (latest?.id.toString() ?? null) !== input.previousReceipt
      )
        throw new HandoffConflict("邮件档案或交接记录已变化，请刷新核对");
      const activeManager = await tx.user.count({
        where: {
          id: actor,
          role: "user",
          teamRole: { in: ["owner", "admin"] },
          status: 1,
          deletedAt: null,
        },
      });
      const proofBoxes = scope.own.filter((b) =>
        source.dossier.intake?.proof.refs.some((r) => r.box === b.id),
      );
      const activeProof = await tx.mailAccount.count({
        where: {
          userId: actor,
          deletedAt: null,
          status: 1,
          OR: proofBoxes.map((b) => ({
            id: BigInt(b.id),
            email: b.email,
            archiveGeneration: b.generation,
          })),
        },
      });
      if (!activeManager || !activeProof)
        throw new HandoffConflict("运营权限或原件邮箱已变化，请刷新核对");
      const people = await tx.user.findFirst({
        where: {
          id: BigInt(input.target),
          role: "user",
          teamRole: "sales",
          status: 1,
          deletedAt: null,
        },
        select: { id: true, email: true, nickname: true, username: true },
      });
      if (!people || !canReceiveSalesHandoff(people.email))
        throw new HandoffConflict("接手人须为在岗业务员");
      const found = await matches(tx, source.peers);
      const customer = found[0];
      if (
        found.length > 1 ||
        (customer && customer.visibility !== "private") ||
        (customer?.id.toString() ?? null) !== input.customerId ||
        (customer?.owner.toString() ?? null) !== input.previousOwner
      )
        throw new HandoffConflict("登记匹配或负责人已变化，请刷新核对");
      if (
        latest &&
        !latest.supersededAt &&
        latest.identityStamp === input.stamp &&
        latest.customerId === customer?.id &&
        latest.ownerId === customer?.owner
      )
        throw new HandoffConflict("这份档案已完成指定，请在登记档案调整负责人");
      const { dossier, peers } = source;
      let customerId: bigint;
      if (customer) {
        customerId = customer.id;
        if (customer.owner !== people.id) {
          await tx.customer.update({
            where: { id: customerId },
            data: { ownerId: people.id },
          });
          await tx.dossierHandoff.updateMany({
            where: { customerId, supersededAt: null },
            data: { supersededAt: new Date() },
          });
        }
      } else {
        const company = dossier.organization.companyVerified
          ? dossier.organization.name
          : null;
        const contact = dossier.business.contact;
        const name = company || contact || peers[0];
        const created = await createRegisteredCustomer(
          tx,
          {
            customerName: name.slice(0, 128),
            companyName: company?.slice(0, 255),
            contactName: contact?.slice(0, 128),
            email: peers[0],
            interestedProduct: (
              dossier.intake?.project ||
              dossier.business.need ||
              ""
            ).slice(0, 255),
            sourceChannel: "邮件交接",
          },
          people.id,
          actor,
        );
        customerId = created.id;
        if (peers.length > 1)
          await tx.customerContact.createMany({
            data: peers.slice(1).map((email) => ({
              customerId,
              userId: people.id,
              name: email,
              email,
            })),
          });
      }
      await tx.dossierHandoff.create({
        data: {
          operationKey: input.operationKey,
          sourceUserId: actor,
          dossierId: input.dossierId,
          identityStamp: input.stamp,
          customerId,
          previousOwnerId: customer?.owner ?? null,
          ownerId: people.id,
          createdCustomer: !customer,
        },
      });
      await createCustomerActivity(
        tx,
        {
          customerId,
          userId: actor,
          activityType: "handoff",
          title: "指定接手人 · " + (people.nickname || people.username),
          relatedType: "dossier_handoff",
          relatedId: people.id,
        },
        { updateCustomerSummary: false },
      );
      return String(customerId);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function acceptHandoff(context: TeamUserContext, id: bigint) {
  if (context.teamRole !== "sales" || !canReceiveSalesHandoff(context.email))
    return false;
  return prisma.$transaction(
    async (tx) => {
      const row = await tx.dossierHandoff.findFirst({
        where: { id, ownerId: context.userId, supersededAt: null },
      });
      if (!row) return false;
      const owned = await tx.customer.count({
        where: {
          id: row.customerId,
          deletedAt: null,
          publicSeaStatus: "private",
          ownerId: context.userId,
        },
      });
      if (!owned) return false;
      if (row.acceptedAt) return true;
      const changed = await tx.dossierHandoff.updateMany({
        where: {
          id,
          ownerId: context.userId,
          supersededAt: null,
          acceptedAt: null,
        },
        data: { acceptedAt: new Date() },
      });
      if (changed.count)
        await createCustomerActivity(
          tx,
          {
            userId: context.userId,
            customerId: row.customerId,
            activityType: "handoff",
            title: "业务员确认接手",
            relatedType: "dossier_handoff",
            relatedId: id,
          },
          { updateCustomerSummary: false },
        );
      return true;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function readHandoffReceipts(ctx: TeamUserContext, page: number) {
  const access = ctx.isCompanyManager
    ? Prisma.sql`h.source_user_id=${ctx.userId}`
    : Prisma.sql`h.owner_id=${ctx.userId} AND h.superseded_at IS NULL AND COALESCE(c.owner_id,c.user_id)=${ctx.userId} AND c.public_sea_status='private'`;
  const from = Prisma.sql`FROM dossier_handoffs h JOIN customers c ON c.id=h.customer_id AND c.deleted_at IS NULL
    JOIN users u ON u.id=h.owner_id WHERE ${access}`;
  const [{ n }] = await prisma.$queryRaw<
    { n: bigint }[]
  >`SELECT COUNT(*) n ${from}`;
  const pages = Math.max(1, Math.ceil(Number(n) / 20));
  const current = Math.max(1, Math.min(page, pages));
  const rows = await prisma.$queryRaw<
    {
      id: bigint;
      customerId: bigint;
      title: string;
      owner: string;
      assigned: Date;
      accepted: Date | null;
      superseded: Date | null;
    }[]
  >`
    SELECT h.id,h.customer_id customerId,c.customer_name title,COALESCE(NULLIF(u.nickname,''),u.username) owner,
    h.assigned_at assigned,h.accepted_at accepted,h.superseded_at superseded ${from}
    ORDER BY (h.superseded_at IS NULL AND h.accepted_at IS NULL) DESC,h.assigned_at DESC,h.id DESC LIMIT 20 OFFSET ${(current - 1) * 20}`;
  return { rows, pages, current };
}
