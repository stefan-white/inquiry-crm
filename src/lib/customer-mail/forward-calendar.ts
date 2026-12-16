import { cache } from "react";
import type { TeamUserContext } from "@/lib/team-permissions";
import { readCustomerDeadlines, readForwardCalendarTasks } from "./first-contact";
import { readVerifiedReplies } from "./first-contact-replies";
import { responseTiming, responseWorkCalendar } from "./response-work-calendar";
import { readSalesTaskCopies } from "./sales-forwards";

export type ContactProgress = {
  person: string;
  subject: string;
  source: string | null;
  deadline: Date | null;
  deadlineKind: string;
  next: string;
  response: string;
  replyAt: Date | null;
  replyHref: string | null;
  registeredAt: Date | null;
  method: string | null;
  appointment: Date | null;
  followed: boolean;
};

// React deduplicates the two calendar modes within a single server render.
export const forwardCalendar = cache(async (context: TeamUserContext, ids?: bigint[]) => {
  const tasks = await readForwardCalendarTasks(context, ids);
  const result = new Map<bigint, ContactProgress>();
  const calendar = responseWorkCalendar(process.env.CRM_RESPONSE_WORK_CALENDAR);
  for (let offset = 0; offset < tasks.length; offset += 50) {
    const batch = tasks.slice(offset, offset + 50);
    const keys = batch.map(row => row.id);
    const [copies, replies, deadlines] = await Promise.all([
      readSalesTaskCopies(context, keys), readVerifiedReplies(context.userId, batch), readCustomerDeadlines(keys),
    ]);
    for (const row of batch) {
      // A salesperson may see the assignment without having any readable copy.
      // Never use a manager's subject, body or source link as a fallback.
      const personal = copies.get(row.id)?.[0];
      const source = !context.isCompanyManager ? personal?.href ?? null :
        row.archived ? "/dashboard/mail/archive?id=" + row.archived :
          "/dashboard/mail/evidence?" + new URLSearchParams({
            source: "inbox", id: String(row.inbox), account: String(row.account), generation: String(row.generation),
          });
      const subject = (context.isCompanyManager ? row.subject : personal?.subject)?.trim() ?? "";
      const reply = replies.get(row.id);
      const customer = deadlines.get(row.id)?.deadlineAt ?? null;
      const timing = row.businessReceivedAt ? responseTiming(row.businessReceivedAt, customer, calendar) : null;
      const earlier = customer && (!timing || customer < timing.deadline);
      const responded = !!row.contactedAt || !!row.doneAt || reply?.state === "sent";
      const response = reply?.state === "sent" ? "已核实对客邮件回复" :
        responded ? "已登记首联" : reply?.state === "failed" ? "对客发件已退回" :
          reply?.state === "not_found" ? "已采集邮件中尚未发现对应回复" : "对客回复待核实";
      const appointment = row.doneAt && row.contactedAt ? row.nextAt : null;
      const next = appointment ? row.followedAt ? "已登记后续跟进" : row.nextStep?.trim() || "按预约跟进" :
        responded ? "核对后续承诺与交付" : reply?.state === "failed" ? "核对退信并安排重发" :
        row.acceptedAt ? "联系客户并登记结果" : "确认接手并联系客户";
      result.set(row.id, {
        registeredAt: row.doneAt ? row.contactedAt : null, method: row.method, appointment, followed: !!row.followedAt,
        person: row.person, subject, source, response, next,
        deadline: responded ? null : earlier ? customer : timing?.deadline ?? null,
        deadlineKind: earlier ? "客户截止" : "24 小时响应时限",
        replyAt: reply?.state === "sent" ? reply.at : null,
        replyHref: reply?.state === "sent" ? reply.href : null,
      });
    }
  }
  return result;
});
