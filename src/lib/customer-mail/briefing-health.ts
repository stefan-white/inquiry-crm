import { z } from "zod";

export const reportShape = z.object({
  inquiryChannel: z.literal("direct"), window: z.string().min(1), source: z.string().min(1),
  generatedAt: z.iso.datetime(), degraded: z.array(z.string()).optional(),
  points: z.array(z.object({
    title: z.string().trim().min(1), action: z.string().trim().min(1),
    references: z.array(z.object({ label: z.string(), href: z.string().regex(/^\/dashboard(?:[/?#]|$)/) })).optional(),
  })).min(1),
});

export { reportError } from "../safe-log";

export const localStamp = (time: number) => new Date(time + 8 * 3600000).toISOString();
export function expectedWindow(day: string) {
  const prior = new Date(Date.parse(day + "T00:00:00Z") - 86400000).toISOString().slice(0,10);
  return prior + " 09:00 至 " + day + " 09:00（北京）";
}
export function reportStatus(value: unknown, day: string) {
  if (value == null) return "missing";
  const parsed = reportShape.safeParse(value);
  if (!parsed.success || !validEdition(value,day)) return "invalid";
  return parsed.data.degraded?.length ? "degraded" : "ready";
}
export function schedule(now: number) {
  const local = localStamp(now);
  const hour = localStamp(now - 10 * 60000);
  return { day:local.slice(0,10), due:local.slice(11,16) >= "09:05",
    hourDay:hour.slice(0,10), hour:hour.slice(11,13) };
}
export function transitions(previous: string[], current: string[]) {
  return { raised:current.filter(x => !previous.includes(x)), cleared:previous.filter(x => !current.includes(x)) };
}

const dashboardLink = z.object({label:z.string(),href:z.string().regex(/^\/dashboard(?:[/?#]|$)/)});
export const hourlyShape = z.object({inquiryChannel:z.literal("direct").optional(), at:z.iso.datetime(),
  summary:z.string().trim().min(1), reminders:z.array(z.string()),references:z.array(dashboardLink)});
export const editionShape = reportShape.extend({attempts:z.number().int().positive().optional(),primary:z.boolean().optional(),inquiryChannel:z.literal("direct").optional(),
  generatedAt:z.iso.datetime().optional(), evidenceDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()});

export function validEdition(value:unknown,day:string,supplement=false) {
  const parsed=editionShape.safeParse(value);
  if(!parsed.success) return null;
  const n=parsed.data;
  if(n.inquiryChannel==="direct"){
    if(n.window!==expectedWindow(day)) return null;
    const start=Date.parse(day+"T09:00:00+08:00");
    if(!n.generatedAt || Date.parse(n.generatedAt)<start ||
      (!supplement && Date.parse(n.generatedAt)>=start+(1440-540)*60000)) return null;
  }
  return n;
}
export function isAutomaticNotice(subject:string) {
  return /(?:验证码|驗證碼|一次性密[码碼]|(?:verification|sign[- ]?in|security|one.time|access) code\b|\bshared (?:["“].+?["”]|a (?:file|folder|document)) with you\b|与你共享了|向你共享了)/iu.test(subject);
}
