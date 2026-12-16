import type { Prisma } from "@/generated/prisma/client";

export type ContactDates = {
  lastMailAt: string | null;
  lastManualAt: string | null;
  lastContactAt: string | null;
  nextAppointmentAt: string | null;
  daysWithoutContact: number | null;
};

export const dealStatuses = ["已成交", "进行中", "沉睡", "疑似漏跟", "丢单"] as const;

export const followupStatuses = ["待交接", "跟进中", "沉默", "已丢"] as const;

/** A registry display name may itself be an email address. */
export function customerTitle(
  company: string | null,
  registered: string | null,
  contact: string | null,
  email: string | null,
) {
  const name = registered?.trim();
  const person = contact?.trim();
  const usable = (value?: string | null) => (value && !value.includes("@") ? value : null);
  const companyLabel =
    name &&
    /(?:公司|工厂|研究院|集团|制品厂|\b(?:group|holdings?|ltd\.?|limited|inc\.?|gmbh|corporation|llc))$/i.test(name)
      ? usable(name)
      : null;
  return usable(company?.trim()) || companyLabel || usable(person) || usable(name) || email || name || "客户名称待核实";
}

const oldPrompts =
  /^(?:核对(?:最近来信，确认下一步回复|档案并安排下一步|原询盘，确认一位在岗接手人|最近往来，确认一位在岗接手人|往来目的，确认后续联系人|经办记录，确认由谁继续跟进)|先(?:核实客户的具体需求|向经办人确认项目近况，再决定是否联系客户|核对是否已经报价，再安排回复)|查看客户是否已回复，确认下一次跟进时间|向收件业务员确认是否已接手)[。.]?$/;
export function manualNextStep(value?: string | null) {
  const text = value?.trim();
  return text && !oldPrompts.test(text) ? text : null;
}
const shanghaiDay = (date: number) => Math.floor((date + 8 * 3600_000) / 86400_000);
const appointmentDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function customerNextStep(
  input: {
    manual?: string | null;
    appointment?: string | null;
    status: string;
    handler?: string;
    last: string | null;
    lastOutbound?: string | null;
  },
  now = Date.now(),
) {
  const manual = manualNextStep(input.manual);
  if (manual) return manual;
  if (input.status === "已丢") return null;
  if (input.appointment) {
    const day = appointmentDate.format(new Date(input.appointment));
    return "预约跟进 " + day;
  }
  if (input.status === "待交接") {
    return input.handler?.startsWith("已转给 ") ? "等待" + input.handler.slice(4) + "确认接手" : "等待指定负责人";
  }
  if (!input.last) return null;
  const days = Math.max(0, shanghaiDay(now) - shanghaiDay(Date.parse(input.last)));
  if (input.lastOutbound === input.last) return "等待客户回复（" + (days ? days + " 天" : "今天已发") + "）";
  return days ? days + " 天未联系" : "今天已联系";
}

export type DealStatus = (typeof dealStatuses)[number];

export type FollowupStatus = (typeof followupStatuses)[number];

// Preserve the values used by team totals, follow-up records and historical imports.
export const storedDeal: Record<DealStatus, string> = {
  已成交: "成交",
  进行中: "进行中",
  沉睡: "暂停跟进",
  疑似漏跟: "疑似漏跟",
  丢单: "已流失",
};

export function recordedDeal(status: string) {
  return dealStatuses.find((value) => status === value || status === storedDeal[value]);
}

export type DossierWorkflow = {
  deal: DealStatus;
  followup: FollowupStatus;
  nextAction: string | null;
};

export function customerWorkflow(
  customer: { status: string; followupStatus?: string | null; nextAction?: string | null },
  contact: ContactDates | undefined,
  hasActiveOwner: boolean,
  now = new Date(),
): DossierWorkflow {
  const appointment = contact?.nextAppointmentAt ? Date.parse(contact.nextAppointmentAt) : null;
  const last = contact?.lastContactAt ? Date.parse(contact.lastContactAt) : null;
  const overdue = appointment !== null && appointment < +now && (last === null || last < appointment);
  const quiet = (contact?.daysWithoutContact ?? 0) > 90 && (appointment === null || appointment < +now);
  const deal = recordedDeal(customer.status) ?? (overdue ? "疑似漏跟" : quiet ? "沉睡" : "进行中");
  const followup =
    followupStatuses.find((s) => s === customer.followupStatus) ??
    (!hasActiveOwner ? "待交接" : quiet ? "沉默" : "跟进中");
  return { deal, followup, nextAction: customer.nextAction?.trim() || null };
}

type ContactLike = {
  id: bigint;
  customerId: bigint;
  userId: bigint;
  isPrimary: number;
  [key: string]: unknown;
};

export function serializeContact(contact: ContactLike) {
  return {
    ...contact,
    id: contact.id.toString(),
    customerId: contact.customerId.toString(),
    userId: contact.userId.toString(),
    isPrimary: contact.isPrimary === 1,
  };
}

export function readCustomer(db: Prisma.TransactionClient, id: bigint, access: Prisma.CustomerWhereInput) {
  return db.customer.findFirst({ where: { AND: [access, { id }] } });
}

export function serializeCustomer<T extends { id: bigint; userId: bigint; ownerId: bigint | null }>(customer: T) {
  return {
    ...customer,
    id: customer.id.toString(),
    userId: customer.userId.toString(),
    ownerId: customer.ownerId?.toString() ?? null,
  };
}

export async function readCustomerMeta(db: Prisma.TransactionClient, customerId: bigint, ownerId: bigint) {
  const [contacts, owner, collaboratorLinks] = await Promise.all([
    db.customerContact.findMany({
      where: { customerId, deletedAt: null },
      orderBy: [{ isPrimary: "desc" }, { updatedAt: "desc" }],
    }),
    db.user.findFirst({
      where: { id: ownerId, deletedAt: null },
      select: { id: true, username: true, nickname: true, departmentId: true },
    }),
    db.customerCollaborator.findMany({
      where: { customerId, deletedAt: null },
      select: { userId: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const collaborators = collaboratorLinks.length
    ? await db.user.findMany({
        where: { id: { in: collaboratorLinks.map((item) => item.userId) }, deletedAt: null },
        select: { id: true, username: true, nickname: true, departmentId: true },
      })
    : [];
  return {
    contacts: contacts.map(serializeContact),
    owner: owner ? { ...owner, id: owner.id.toString(), departmentId: owner.departmentId?.toString() ?? null } : null,
    collaborators: collaborators.map((item) => ({
      ...item,
      id: item.id.toString(),
      departmentId: item.departmentId?.toString() ?? null,
    })),
  };
}
