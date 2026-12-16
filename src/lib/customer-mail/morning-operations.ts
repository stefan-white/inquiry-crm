import { reportError } from "./briefing-health";
import type { TeamUserContext } from "../team-permissions";
import { prisma } from "../prisma";
import { getCustomerAccessWhere } from "../team-permissions";
import { maskForModel } from "../ai-model";
import { readContactCounts } from "./first-contact";
import { readFollowupWork } from "./followup-work";
import type { EditorialNote } from "./briefing";
import { readUsage, triageNewInquiries } from "./inquiry-triage";
import { shanghaiDay } from "./inquiry-calendar";
import { readInquiryQueueCounts } from "./inquiry-queue-view";
import { readPlatformReview } from "./platform-review";

type Point = EditorialNote["points"][number];
const link = (label: string, href: string) => ({ label, href });
const board = "/dashboard/followups";
const queue = (label: string, key: string) => link(label, board + "?queue=" + key);
const first = (label: string, status: string) => link(label, board + "/first-contact?status=" + status);

async function dueActions(ctx: TeamUserContext, day: string) {
  const tomorrow = new Date(Date.parse(day + "T00:00:00+08:00") + 86400000);
  const actions = await prisma.salesMatterAction.findMany({
    where: { completedById: null, dueAt: { lt: tomorrow } },
    orderBy: [{dueAt:"asc"}, {id:"asc"}],
    select: { title:true, dueAt:true, responsibleId:true,
      matter: {select:{id:true,customerId:true,counterparty:true,assigneeId:true}} },
  });
  if (!actions.length) return [];
  const [customers, people] = await Promise.all([
    prisma.customer.findMany({where:{AND:[await getCustomerAccessWhere(ctx),
      {deletedAt:null,publicSeaStatus:"private",id:{in:actions.flatMap(a=>a.matter.customerId ? [a.matter.customerId] : [])}}]},
      select:{id:true,customerName:true}}),
    prisma.user.findMany({where:{id:{in:actions.map(a=>a.responsibleId ?? a.matter.assigneeId)},role:"user"},
      select:{id:true,nickname:true,username:true}}),
  ]);
  const names = new Map(customers.map(c => [c.id, c.customerName]));
  const users = new Map(people.map(u => [u.id, u.nickname || u.username]));
  return actions.flatMap(a => {
    const m = a.matter;
    const customer = m.customerId ? names.get(m.customerId) : m.counterparty || "客户待核";
    return customer ? [{customer, id:String(m.id), owner:users.get(a.responsibleId ?? m.assigneeId) || "责任人待核",
      title:a.title, dueAt:a.dueAt.toISOString()}] : [];
  });
}

// This section stays local. Never let the model infer a salesperson's assignment or completion.
export async function morningOperations(ctx: TeamUserContext, now: Date): Promise<Point[]> {
  if (!ctx.isCompanyManager) return [];
  const day = shanghaiDay(now);
  const [work, contacts, matters] = await Promise.allSettled([
    readFollowupWork(ctx, { channel: "direct", queue: "missing" }, now),
    readContactCounts(ctx),
    dueActions(ctx, day),
  ]);
  const lines: Point[] = [];
  if (matters.status === "fulfilled") {
    const due = matters.value;
    if (due.length) {
      const top = [...new Map([...due].reverse().map(a => [a.id, a])).values()].sort((a,b) => a.dueAt.localeCompare(b.dueAt)).slice(0,3);
      lines.push({
        title: "今天到期或已逾期的采购行动 " + due.length + " 项",
        action: top.map(a => [shanghaiDay(new Date(a.dueAt)), maskForModel(a.owner,32), maskForModel(a.customer,55), maskForModel(a.title,85)].join(" · ")).join("。"),
        references: top.map(a => link(maskForModel(a.customer,55) + " · 查看采购事项", "/dashboard/operations?matter=" + a.id)),
      });
    }
  }
  if (work.status === "fulfilled") {
    const { counts, items } = work.value;
    const recent = items.filter(i => i.when >= shanghaiDay(new Date(+now - 7 * 86400000))).slice(0,2);
    lines.push({
      title: "运营交接 · 当前待办（含历史）",
      action: "可能漏转 " + counts.missing + " 条，已转待确认 " + counts.forwarded + " 条，交接待核实 " + counts.review +
        " 条，到期跟进 " + counts.due + " 条。" + (recent.length ? "先核对发件原件和接收人。" + recent.map(i =>
          i.when + " " + maskForModel(i.title,55) + " · " + maskForModel(i.need,75)).join("。") : "请对照发件原件和接手记录，避免重复转交。"),
      references: [queue("可能漏转","missing"), queue("已转待确认","forwarded"), queue("交接待核实","review"), queue("到期跟进","due")],
    });
  }
  if (contacts.status === "fulfilled") {
    const c = contacts.value;
    lines.push({
      title: "业务员首联 · 当前任务（含历史）",
      action: "待指派 " + c.unassigned + " 条，待接手 " + c.waiting + " 条，待首联 " + c.assigned +
        " 条，到期询盘跟进 " + c.due + " 条。先核对接手人和实际联系记录，未登记的请补记。",
      references: [first("待指派","unassigned"), first("待接手","waiting"), first("待首联","assigned"), first("到期询盘","due")],
    });
  }
  [work, contacts, matters].forEach((result, index) => {
    if (result.status === "rejected") reportError(["运营交接","首联任务","采购行动"][index], result.reason, day);
  });
  const missing = [work, contacts, matters].flatMap((r,i) => r.status === "rejected" ? [["运营交接","首联任务","采购行动"][i]] : []);
  if (missing.length) lines.push({ title: "跟进数据待核对", action: missing.join("、") + "未能读取，请打开跟进看板核对。", references:[queue("跟进看板","all")] });
  return lines;
}

export async function morningTriage(ctx: TeamUserContext, start: Date, end: Date): Promise<Point[]> {
  if (!ctx.isCompanyManager) return [];
  const analysis = link("核对邮件分析队列", "/dashboard/operations/mail-analysis");
  const points: Point[] = [];
  const platform = await readPlatformReview(ctx, start, end);
  const dayLink = (day: string) => link(day + " 平台待核", "/dashboard/operations/mail-analysis?date=" + day + "#platform-review");
  if (platform === null) {
    points.push({title:"平台通知待核对",action:"本窗口的平台待核数量未知，请检查原件和处理队列。",
      references:[dayLink(shanghaiDay(start)),dayLink(shanghaiDay(end))]});
  } else if (platform.length) {
    const days = [...new Set(platform.map(item => shanghaiDay(new Date(item.at))))];
    const summaries = platform.filter(item => item.summary).length;
    const detail = summaries ? `含昨日消息汇总 ${summaries} 封，其他通知 ${platform.length - summaries} 封。汇总中的买家可能重复。` : "";
    points.push({title:`平台待核 ${platform.length} 封`,action:detail + "请到平台核对买家和具体采购内容，暂不计入新增询盘。",
      references:days.map(dayLink)});
  }
  try {
    const counts = await readInquiryQueueCounts(ctx.userId);
    if (counts.pending || counts.retry || counts.stopped) points.push({
      title: "邮件分析队列仍有未决记录",
      action: `生成时本账号全部日期共待分析 ${counts.pending} 封，待重试 ${counts.retry} 封，已停止重试 ${counts.stopped} 封。` + (Number(counts.stopped) ? "请优先核对停止重试的原件。" : "请查看分诊队列和下次可重试时间。"),
      references: [analysis],
    });
  } catch (error) {
    reportError("分析队列", error, shanghaiDay(end));
    points.push({ title: "邮件分析队列待核对", action: "未能读取队列，待分析数量未知。", references: [analysis] });
  }
  if (process.env.CRM_INQUIRY_AI !== "on") return points;
  try {
    const [yesterday, today, snapshot] = await Promise.all([
      readUsage(shanghaiDay(start)), readUsage(shanghaiDay(end)), triageNewInquiries({apply:false}),
    ]);
    if (snapshot.state !== "ok") throw Error("unavailable");
    const owner = snapshot.owners.find(o => o.owner === String(ctx.userId));
    if (!owner) throw Error("missing owner");
    const pending = owner.list.filter(i => Date.parse(i.at) < +end);
    const inWindow = pending.filter(i => Date.parse(i.at) >= +start).length;
    if (!pending.length && !today.failed && !yesterday.failed) return points;
    const failed = today.failed + yesterday.failed;
    return [...points, {
      title: pending.length ? "询盘分诊尚未完成" : "分诊曾遇到异常",
      action: "截止前的邮件中，仍有 " + pending.length + " 条候选待判，其中本窗口 " + inWindow + " 条。" +
        (failed ? "昨日和今日截至生成时共 " + failed + " 次请求失败，重试也计次。" : "") +
        (inWindow ? "当前询盘数可能偏低，请先核对收件箱。" : ""),
      references: [analysis, link("邮箱状态","/dashboard/mail/settings"), queue("查看询盘","all")],
    }];
  } catch (error) {
    reportError("分诊状态", error, shanghaiDay(end));
    return [...points, {title:"分诊状态待核对", action:"暂时无法核对待判邮件，询盘数仅包含已识别记录。", references:[analysis,link("邮箱状态","/dashboard/mail/settings")]}];
  }
}
