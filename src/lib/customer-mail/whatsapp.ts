import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCustomerAccessWhere, type TeamUserContext } from "@/lib/team-permissions";
import type { Inquiry } from "./daily";
import { phaseOneReview } from "./whatsapp-workflow";

export const whatsAppReview = z.object({
  phaseOne: phaseOneReview.optional(),
  mailStatus: z.enum(["已核到客户直接来信", "已核到网站或平台通知", "本次仅见 WhatsApp", "邮件关联待核实"]),
  note: z.string(),
  need: z.string(),
  next: z.string(),
  historical: z.boolean(),
  proofs: z.array(z.object({ label: z.string(), href: z.string().regex(/^\/dashboard\/mail\/(?:archive|evidence)\?/) })),
  firstOther: z.object({ at: z.iso.datetime(), kind: z.enum(["网站表单", "邮件询盘"]), source: z.string(),
    href: z.string().regex(/^\/dashboard\/mail\/(?:archive|evidence)\?/) }).nullable(),
  messageIds: z.array(z.string()),
  originals: z.array(z.string()),
  matches: z.array(z.object({ key: z.string(), at: z.iso.datetime() })),
});

export async function reviewedWhatsApp(ctx: TeamUserContext, customerId?: bigint) {
  const leads = await prisma.lead.findMany({
    where: { userId: ctx.userId, sourceType: "whatsapp", deletedAt: null, customerId: customerId ?? { not: null } },
    select: { id: true, title: true, customerId: true, createdAt: true, remark: true },
    orderBy: { createdAt: "desc" },
  });
  if (!leads.length) return [];
  const visible = await prisma.customer.findMany({
    where: { AND: [await getCustomerAccessWhere(ctx), { id: { in: leads.flatMap(l => l.customerId ? [l.customerId] : []) } }] },
    select: { id: true },
  });
  const ids = new Set(visible.map(c => c.id));
  return leads.flatMap(lead => {
    if (!lead.customerId || !ids.has(lead.customerId)) return [];
    try {
      const data = whatsAppReview.parse(JSON.parse(lead.remark || ""));
      return [{ ...data, id: String(lead.id), customerKey: String(lead.customerId), title: lead.title, at: lead.createdAt.toISOString(), href: "/dashboard/customers/" + lead.customerId }];
    } catch { return []; }
  });
}

export function mergeWhatsApp(items: Inquiry[], reviews: Awaited<ReturnType<typeof reviewedWhatsApp>>, start: Date, end: Date, forHandoff = false) {
  const indexed = new Map(items.map(i => [i.key, i]));
  for (const row of reviews) {
    const seen = new Map(row.matches.map(m => [m.key,m]));
    for (const item of indexed.values()) {
      if (item.kind !== "转发线索" && item.originalMessageId && row.messageIds.includes(item.originalMessageId)) {
        seen.set(item.key, { key: item.key, at: item.at });
      }
    }
    const matches = [...seen.values()].sort((a,b) => a.at.localeCompare(b.at));
    const first = matches[0];
    const at = [row.at, first?.at, row.firstOther?.at].filter((v): v is string => !!v).sort()[0];
    const original = first && indexed.get(first.key);
    const linked = matches.flatMap(m => {
      const item = indexed.get(m.key);
      return item && item.kind !== "转发线索" ? item.whatsappHandoff?.mail ?? [item] : [];
    });
    const proof = linked.find(i => i.href);
    for (const match of matches) indexed.delete(match.key);
    if (at < start.toISOString() || at >= end.toISOString()) continue;
    const key = "whatsapp/" + row.id;
    let inquiry: Inquiry;
    if (original && original.at === at) {
      inquiry = { ...original, whatsappHref: row.href };
    } else if (row.firstOther?.at === at) {
      const origin = row.firstOther;
      inquiry = {key, kind: origin.kind, at, title:row.title, peer:"", need:row.need, source:origin.source,
        stage:row.mailStatus, href:origin.href, whatsappHref:row.href};
    } else {
      inquiry = { key, kind: "WhatsApp", at, title: row.title, peer: "", need: row.need,
        source: "WhatsApp", stage: row.mailStatus, href: row.href, mailHref: proof?.mailHref || (proof?.href.startsWith("/dashboard/mail/") ? proof.href : undefined) };
    }
    if (forHandoff) inquiry.whatsappHandoff = { customerKey: row.customerKey, customerHref: row.href,
      evidenceHref: row.href + "#whatsapp-" + row.id, historical: row.historical, mail: linked };
    indexed.set(inquiry.key, inquiry);
  }
  return [...indexed.values()];
}
