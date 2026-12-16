import { prisma } from "@/lib/prisma";
import type { TeamUserContext } from "@/lib/team-permissions";
import { matchCustomerAddresses } from "@/lib/customers/address-book";
import { canReceiveSalesHandoff, emailAddress, externalPeer, formBuyer, forwarded, forwardOrigin, reviewChannels } from "./identity";
import { configuredProjectMarkets } from "./assignment-suggestions";
import { reviewAssignment, type Assessment } from "./mail-review";
import type { readMailEvidence } from "./original-evidence";

type Mail = Exclude<Awaited<ReturnType<typeof readMailEvidence>>, null | undefined | { kind: "index" }>;

export async function reviewContext(ctx: TeamUserContext, mail: Mail, accountId: bigint, generation: number, assessment: Assessment) {
  const { userId, isCompanyManager: manager } = ctx;
  const subject = mail.subject || "";
  const sender = emailAddress(mail.sender);
  const channels = reviewChannels([], []);
  const incoming = ["inbox", "archive", "custom"].includes(mail.folder);
  const form = incoming && formBuyer(sender, subject, mail.body, channels);
  const direct = incoming && !form && externalPeer(sender, channels) && !forwarded.test(subject);
  const forward = !direct && !form && channels.internal(sender) && forwardOrigin(mail.body, subject, channels);
  const peer = direct ? sender : form ? form.peer : forward ? forward.peer : "";
  const where = { userId, accountId, generation };
  const [buyers, last, users, inactive, anchors] = await Promise.all([
    matchCustomerAddresses(prisma, peer ? [peer] : [], manager ? null : userId),
    peer ? prisma.inquiryMailEvent.findFirst({
      where: { ...where, peer, occurredAt: { lt: mail.at }, type: { in: ["inquiry", "out"] } },
      select: { occurredAt: true, type: true }, orderBy: { occurredAt: "desc" },
    }) : null,
    manager ? prisma.user.findMany({ where: { status: 1, deletedAt: null, role: "user", teamRole: "sales" },
      select: { id: true, username: true, nickname: true, email: true }, orderBy: { id: "asc" } }) : [],
    manager ? prisma.salesDeparture.findMany({ where: { effectiveAt: { lte: new Date() } }, select: { userId: true } }) : [],
    manager && peer ? prisma.inquiryMailEvent.findMany({
      where: { ...where, occurredAt: mail.at, type: "inquiry", peer,
        ...(mail.kind === "archive" && { archiveId: mail.originalId }) }, select: { id: true },
    }) : [],
  ]);
  const matches = anchors.length ? await prisma.firstContactTask.findMany({
    where: { sourceUserId: userId, peer, anchorId: { in: anchors.map(a => a.id) },
      ...(mail.kind === "inbox" && { sourceMessageId: mail.originalId }) },
    select: { assigneeId: true, doneAt: true, salesMatter: { select: { assigneeId: true, proposedId: true } } }, take: 2,
  }) : [];
  const sellers = users.filter(u => canReceiveSalesHandoff(u.email) && !inactive.some(i => i.userId === u.id))
    .map(u => ({ id: u.id, name: u.nickname || u.username, email: u.email }));
  const tasks = matches.map(t => ({ assigneeId: t.salesMatter?.assigneeId ?? t.assigneeId,
    done: !!t.doneAt, pendingTransfer: !!t.salesMatter?.proposedId }));
  const assignment = manager ? reviewAssignment({ buyers, sellers, tasks, direct, subject, body: mail.body,
    territories: configuredProjectMarkets(process.env.CRM_SALES_PROJECT_MARKETS), assessment }) : null;
  const customer = buyers.length === 1 && buyers[0].visibility === "private" ? buyers[0] : null;
  return {
    assignment,
    customerId: customer ? String(customer.id) : null,
    record: customer?.title || (!peer ? "无法确认客户邮箱" : buyers.length ? "客户档案待核实" : "未匹配到可见客户档案"),
    history: last ? "本邮箱上次" + (last.type === "out" ? "发件" : "询盘") + "记录 · " +
      last.occurredAt.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) : null,
  };
}
