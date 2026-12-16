import Link from "next/link";
import { MailOutlined } from "@/app/dashboard/WorkspaceIcons";
import mailStyles from "@/components/MailReader.module.css";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { mailReturnPath, withInquiryReturn, withMailReturn } from "@/lib/customer-mail/original-navigation";
import SourceReturnLink from "@/components/SourceReturnLink";
import {
  contactLabels,
  readFirstContacts,
} from "@/lib/customer-mail/first-contact";
import ContactAction from "./ContactAction";
import styles from "../work.module.css";

const path = "/dashboard/followups/first-contact";
const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
  hour12: false,
});
export default async function FirstContacts({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string; task?: string; returnTo?: string }>;
}) {
  const user = await getUserFromCookie();
  const ctx = user && (await getTeamUserContext(user));
  if (!ctx) redirect("/login");
  const params = await searchParams;
  const data = await readFirstContacts(ctx, params.status, params.page, params.task);
  const returnTo = mailReturnPath(params.returnTo);
  const preserveReturn = (destination: string) => returnTo ? withInquiryReturn(destination, returnTo) : destination;
  const href = (status: string, page = 1) =>
    preserveReturn(path + "?" + new URLSearchParams({ status, page: String(page) }));
  const originalReturn = (task: string) => data.taskOnly
    ? preserveReturn(path + "?" + new URLSearchParams({ task }))
    : href(data.status, data.page);
  return (
    <section className={styles.work} aria-label="首联任务">
      <header className={styles.header}>
        <div>
          <h1>{ctx.isCompanyManager ? "团队首联任务" : "我的首联任务"}</h1>
          <p>
            {ctx.isCompanyManager
              ? "核对询盘原信与经办建议，并在网易企业邮箱完成邮件转发。"
              : "确认接手后，登记实际沟通、客户反馈和下一次预约。"}
          </p>
        </div>
        {returnTo ? <SourceReturnLink href={returnTo}>{returnTo.endsWith("#inquiry-briefing") ? "返回询盘日报" : "返回询盘日历"}</SourceReturnLink>
          : <Link href="/dashboard/followups">跟进看板</Link>}
      </header>
      <div className={`${styles.panel} ${styles.contacts}`}>
        <nav className={styles.filters} aria-label="首联状态">
          {data.statuses.map((status) => (
            <Link
              key={status}
              href={href(status)}
              aria-current={status === data.status ? "page" : undefined}
            >
              {contactLabels[status]}（{data.counts[status]}）
            </Link>
          ))}
        </nav>
        <header>
          <h2>{contactLabels[data.status]}</h2>
          {data.taskOnly && <Link href={href(data.status)}>查看全部任务</Link>}
        </header>
        {data.items.map((item) => (
          <article
            key={item.id}
            className={styles.detail}
            aria-label={"首联任务 " + item.id}
          >
            <div className={styles.deep}>
              <div className={styles.origin}>
              <strong>{item.peer}</strong>
              <p>
                {item.website ? "官网提交" : "原始收件"} {time.format(item.receivedAt)}
                {item.assignee && " · 接手人 " + item.assignee}
              </p>
              {item.lane && (
                <p>
                  来源 {item.lane} · {item.basis}
                </p>
              )}
              </div>
              <div className={styles.contactEvidence}>
              {item.assignedAt && (
                <p>
                  {item.assignedBy || "系统"} 于 {time.format(item.assignedAt)}{" "}
                  指派
                </p>
              )}
              {item.brief && <p>需求摘要 · {item.brief}</p>}
              {item.acceptedAt && <p>确认接手 · {time.format(item.acceptedAt)}</p>}
              {item.businessReceivedAt && item.responseDeadline && <p>
                邮箱收件 · {time.format(item.businessReceivedAt)} · 24 小时响应时限 {time.format(item.responseDeadline)}（北京时间）
              </p>}
              {!item.contactedAt && !item.doneAt && item.reply?.state !== "sent" && item.responseDeadline && <p>
                {item.workReminder ? `按工作时段提醒 ${time.format(item.workReminder)}（北京时间）` : "工作日历待配置或覆盖不足"}
              </p>}
              {item.customerDeadline && <p>
                {item.priorityCustomer && <strong>优先 · </strong>}客户明确截止 {time.format(item.customerDeadline.at)}（北京时间）
                {" · 人工确认依据："}{item.customerDeadline.evidence}
              </p>}
              {item.reminderDue && (
                <p className="font-semibold text-[#422874]">响应提醒已到</p>
              )}
              {item.reply?.state === "sent" && <p>
                已核实对客邮件回复 · {time.format(item.reply.at)}（北京时间）{" "}
                {item.reply.href && <Link href={withMailReturn(item.reply.href, originalReturn(item.id))}>查看发件原件</Link>}
              </p>}
              {item.reply?.state === "not_found" && !item.contactedAt && <p>已采集邮件中尚未发现对应回复。</p>}
              {item.reply?.state === "untracked" && !item.contactedAt && <p>经办邮箱的发件覆盖待核对。</p>}
              {item.reply?.state === "failed" && <p>对客发件已退回，请核对重发情况。</p>}
              {item.internalHandoff && (
                <aside aria-label="内部转发核对" className={styles.handoff}>
                  <strong>{item.internalHandoff.checkAssignment ? "转发收件人与任务负责人不同" : "已发现内部往来"}</strong>
                  {item.internalHandoff.evidence ? <>
                    <p>公邮转给 {item.internalHandoff.evidence.recipient}，回信仅发回公邮。
                      {!item.internalHandoff.evidence.covered && "该收件人的发件箱未接入，需另查对客原件。"}</p>
                    <ol>
                      {item.internalHandoff.evidence.initial && <li>
                        <Link prefetch={false} href={withMailReturn(item.internalHandoff.evidence.initial.href, originalReturn(item.id))}>
                          {time.format(item.internalHandoff.evidence.initial.at)} · 较早的同主题问卷
                        </Link>
                      </li>}
                      {item.source && <li>
                        <Link prefetch={false} href={withMailReturn(item.source, originalReturn(item.id))}>
                          {time.format(item.receivedAt)} · {item.internalHandoff.evidence.initial ? "客户催办" : "客户来信"}
                        </Link>
                      </li>}
                      <li><Link prefetch={false} href={withMailReturn(item.internalHandoff.evidence.sent.href, originalReturn(item.id))}>
                        {time.format(item.internalHandoff.evidence.sent.at)} · 运营转发
                      </Link></li>
                      <li><Link prefetch={false} href={withMailReturn(item.internalHandoff.evidence.response.href, originalReturn(item.id))}>
                        {time.format(item.internalHandoff.evidence.response.at)} · 内部回信
                      </Link></li>
                    </ol>
                    {item.internalHandoff.evidence.twoDays && <p>内部回信提到两天内答复，未据此设置客户截止时间。</p>}
                    {item.internalHandoff.checkAssignment && <p>请核实实际承接人。当前负责人未变更。</p>}
                    {item.internalHandoff.evidence.initial && <p>请核对已填问卷的发件原件或客户回执。</p>}
                  </> : <p>内部回信不计入对客首联。请与运营核实承接情况，并确认客户是否已收到回复。</p>}
                </aside>
              )}
              {item.contactedAt && <p>实际首联 · {time.format(item.contactedAt)} · {item.contactMethod}</p>}
              {item.doneAt && (
                <p>
                  {item.doneBy} 于 {time.format(item.doneAt)} 登记首联
                </p>
              )}
              {item.note && <p>{item.note}</p>}
              {item.nextAt && <p>下次跟进 · {time.format(item.nextAt)} · {item.nextStep}</p>}
              {item.followedAt && <p>已跟进 · {time.format(item.followedAt)} · {item.followupNote}</p>}
              {item.customerId && (
                <Link href={"/dashboard/customers/" + item.customerId}>
                  打开匹配的客户档案
                </Link>
              )}
              {item.assignmentSuggestion?.state === "owner" &&
                <p>客户现有负责人 · {item.assignmentSuggestion.name}</p>}
              {item.assignmentSuggestion?.state === "owner_review" &&
                <p>客户已有负责人，当前接续人待运营核对。</p>}
              {item.assignmentSuggestion?.state === "buyer_review" &&
                <p>客户档案匹配待核对。</p>}
              {item.assignmentSuggestion?.state === "location_review" &&
                <p>采购原信的项目落地国家待核对。</p>}
              {item.assignmentSuggestion?.state === "territory" &&
                <p>项目落地国家 · {item.assignmentSuggestion.country}（采购原信
                  {item.assignmentSuggestion.attachment ? `附件 ${item.assignmentSuggestion.attachment}` : "正文"}）
                  {item.assignmentSuggestion.names.length ? ` · 推荐转发给 ${item.assignmentSuggestion.names.join("、")}` : " · 负责区域待配置或确认"}
                </p>}
              {item.source && !item.internalHandoff?.evidence && <Link className={item.website ? undefined : mailStyles.open} prefetch={false} href={withMailReturn(item.source, originalReturn(item.id))}>
                {item.website ? "查看网站登记" : <><MailOutlined aria-hidden />查看本人邮箱原件</>}
              </Link>}
              {item.receivedForwards.map((mail, index) => <p key={mail}>
                <Link className={mailStyles.open} prefetch={false} href={withMailReturn(mail, originalReturn(item.id))}>
                  <MailOutlined aria-hidden />查看本人收到的运营转发{item.receivedForwards.length > 1 ? ` ${index + 1}` : ""}
                </Link>
              </p>)}
              {item.repeated && <p>同一需求重复投递，保留首联记录 ＃{item.repeated.task}，只处理一次。
                <Link prefetch={false} href={withMailReturn(item.repeated.href, originalReturn(item.id))}>
                  查看另一封原件 ＃{item.repeated.id}
                </Link>
              </p>}
              {item.supplements.length > 0 && <ul aria-label="采购补充邮件">
                {item.supplements.map(mail => <li key={mail.href}>
                  <Link prefetch={false} href={withMailReturn(mail.href, originalReturn(item.id))}>
                    {mail.subject || "查看补充邮件原件"}
                  </Link>
                </li>)}
              </ul>}
              </div>
              <div className={styles.contactActions}>
              {ctx.isCompanyManager && data.status === "unassigned" && !item.mapped && (
                <ContactAction action="assign" id={item.id} sales={data.sales} review={item.review} />
              )}
              {item.mapped && <p>已接续到采购事项。{item.matterHref && <Link href={item.matterHref}>打开采购事项</Link>}</p>}
              {!ctx.isCompanyManager && !item.mapped && item.doneAt && item.contactedAt && item.contactMethod && item.doneBy && item.note && (
                <p><Link href={`/dashboard?view=workbench&history=${item.id}`}>接续历史首联</Link></p>
              )}
              {!ctx.isCompanyManager && !item.mapped && !item.doneAt && (
                <ContactAction key={item.acceptedAt ? "complete" : "accept"} action={item.acceptedAt ? "complete" : "accept"} id={item.id} />
              )}
              {!ctx.isCompanyManager && !item.mapped && item.nextAt && !item.followedAt && (
                <ContactAction action="follow" id={item.id} />
              )}
              {!item.doneAt && <details>
                <summary>{item.customerDeadline ? "更正客户截止时间" : "登记客户明确截止时间"}</summary>
                <ContactAction action="customer_deadline" id={item.id} previous={item.customerDeadline?.id} />
              </details>}
              </div>
            </div>
          </article>
        ))}
        {!data.items.length && (
          <p className={styles.empty}>{data.taskOnly ? "这条首联任务目前不可查看。" : `暂无${contactLabels[data.status]}任务`}</p>
        )}
        {data.pages > 1 && (
          <nav className={styles.pager} aria-label="首联任务分页">
            {data.page > 1 && (
              <Link href={href(data.status, data.page - 1)}>上一页</Link>
            )}
            <span>
              {data.page} / {data.pages}
            </span>
            {data.page < data.pages && (
              <Link href={href(data.status, data.page + 1)}>下一页</Link>
            )}
          </nav>
        )}
      </div>
    </section>
  );
}
