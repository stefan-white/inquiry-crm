"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { getMatterHistory, SalesMatterView } from "@/lib/sales-matters";
import { withMailReturn } from "@/lib/customer-mail/original-navigation";
import SalesMatterIntake, { asChinaTime, contactChannels, formatMatterTime as format, MatterCustomerField } from "./SalesMatterIntake";
import styles from "./sales-matter.module.css";

type Matter = SalesMatterView["matters"][number];
type Mode = "assign" | "accept" | "first" | "follow" | "action" | "confirm_mail_action" | "confirm_mail_delivery" | "confirm_mail_feedback" | "link" | "correct_customer" | "transfer" | "takeover" | "decline" | "review_return" | "review_submit" | "review_exclude" | "review_restore" | "review_complete" | "create_customer" | "project_create" | "project_link" | "project_locations" | "project_sale";
const commands: Record<Mode, string> = {
  assign: "指派采购事项",
  accept: "确认接手", first: "登记首次联系", follow: "记录跟进", action: "新增行动",
  confirm_mail_action: "确认邮件行动",
  confirm_mail_delivery: "核实发件交付",
  confirm_mail_feedback: "核实客户回执",
  link: "关联客户档案",
  project_create: "新建工厂项目",
  project_link: "归入已有项目",
  project_locations: "核实项目落地国家",
  project_sale: "核实项目成交",
  correct_customer: "更正客户关联",
  review_return: "退回补充依据", review_submit: "补充依据并重新提交",
  review_complete: "运营补充依据并完成核验",
  create_customer: "核验新客户并建档",
  review_exclude: "确认不是此客户",
  review_restore: "重新核实并撤销排除",
  transfer: "申请改派", takeover: "确认接任", decline: "退回改派",
};
const status = (row: Matter) => row.firstAt ? "跟进中" : row.firstEmailAt ? "已邮件响应" : row.acceptedAt ? "待首联" : "待接手";
const openActions = (row: Matter) => row.actions.filter(action => !action.done);
const types = ["客户要求", "对客承诺", "内部任务", "复查"];
const eventNames: Record<string, string> = { ...commands, assigned: "运营指派", history: "接续历史首联",
  link: "客户身份核对与关联", demo_reset: "本地演示重置",
  confirm_mail_receipt: "客户明确收讫", confirm_mail_resend: "客户反馈需重发" };

export default function SalesMatterPanel({ data, selectedId, compact = false, manager = false, canIntake = false, history = null, evidenceReturnTo }: {
  data: SalesMatterView; selectedId?: string; compact?: boolean; manager?: boolean; canIntake?: boolean;
  evidenceReturnTo?: string;
  history?: Awaited<ReturnType<typeof getMatterHistory>>;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(selectedId || "");
  const [mode, setMode] = useState<Mode | null>(null);
  const [filter, setFilter] = useState("全部");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [intake, setIntake] = useState(false);
  const matter = data.matters.find(row => row.id === selected);
  const returnToMatter = evidenceReturnTo ?? (manager ? `/dashboard/operations?matter=${matter?.id}#team-sales-matters`
    : `/dashboard?view=workbench&matter=${matter?.id}#sales-matters`);
  const assignment = data.assignment && data.assignment.sources.length > 0 && data.people.length > 0 ? data.assignment : null;
  const teamWorkbench = manager && !compact;
  const linkLabel = teamWorkbench ? "核对并关联客户档案" : commands.link;
  if (!data.matters.length && !assignment && !canIntake && !teamWorkbench) return null;
  const counts = [
    { label: "全部", predicate: () => true },
    { label: "待核客户", predicate: (row: Matter) => row.unverified },
    { label: "邮件要求待核", predicate: (row: Matter) => row.emailEvents.some(entry => entry.requests.some(request => !request.recorded)) },
    { label: "待补依据", predicate: (row: Matter) => row.reviewState === "returned" },
    { label: "待运营复核", predicate: (row: Matter) => row.reviewState === "submitted" },
    { label: "待接手", predicate: (row: Matter) => row.incoming || (!row.acceptedAt && !row.firstAt) },
    { label: "待首联", predicate: (row: Matter) => !!row.acceptedAt && !row.firstAt && !row.firstEmailAt },
    { label: "跟进中", predicate: (row: Matter) => !!(row.firstAt || row.firstEmailAt) },
    { label: "改派中", predicate: (row: Matter) => !!row.proposed },
  ];
  const listed = data.matters.filter(counts.find(item => item.label === filter)?.predicate ?? counts[0].predicate);
  function open(id: string) {
    setSelected(id);
    setMode(null);
    setMessage("");
  }
  async function submit(event: FormEvent<HTMLFormElement>, selectedMode: Mode | null = mode, suggestionKey?: string) {
    event.preventDefault();
    const mode = selectedMode;
    if (!mode || busy) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) || "").trim();
    const command: Record<string, unknown> = { type: mode };
    if (mode === "confirm_mail_action") Object.assign(command, {
      key: suggestionKey, title: value("actionName"), dueAt: asChinaTime(value("actionDue")),
    });
    if (mode === "confirm_mail_delivery") Object.assign(command, { key: suggestionKey, actionId: value("deliveryAction") });
    if (mode === "confirm_mail_feedback") Object.assign(command, {
      key: suggestionKey, ...(value("resendDue") && { dueAt: asChinaTime(value("resendDue")) }),
    });
    if (mode === "first" || mode === "follow") {
      Object.assign(command, { at: asChinaTime(value("occurred")), channel: value("channel"), note: value("note"), evidence: value("evidence") });
      if (value("completes")) command.completes = value("completes");
    }
    if (mode === "transfer") command.targetId = value("target");
    if (mode === "project_create" || mode === "project_locations") {
      const countries = value("projectCountries").split(/[\n、,，]+/).map(country => country.trim()).filter(Boolean);
      const basis = value("locationBasis");
      if (countries.length && !basis) { setMessage("请填写项目落地依据"); return; }
      if (mode === "project_create") {
        Object.assign(command, { title: value("projectTitle"), basis: value("basis"),
          locations: countries.map(country => ({ country, basis })) });
      } else {
        Object.assign(command, { projectId: matter?.project?.id, version: matter?.project?.locationVersion, countries, basis });
      }
    }
    if (mode === "project_link") Object.assign(command, { projectId: value("projectId"), basis: value("basis") });
    if (mode === "project_sale") Object.assign(command, {
      projectId: value("projectId"), source: value("saleSource"), basis: value("basis"), at: asChinaTime(value("saleAt")),
    });
    if (mode === "link" || mode === "review_exclude" || mode === "correct_customer" || mode === "review_complete")
      Object.assign(command, { customerId: value("customer"), basis: value("basis") });
    if (mode === "review_complete" || mode === "create_customer") command.source = value("source");
    if (mode === "create_customer") Object.assign(command, {
      companyName: value("companyName"), email: value("email"), basis: value("basis"),
      contactName: value("contactName") || undefined, country: value("country") || undefined,
    });
    if (mode === "correct_customer")
      Object.assign(command, { previousCustomerId: matter?.customerCorrectionFrom, reason: value("reason") });
    if (mode === "review_return") command.reason = value("reason");
    if (mode === "review_submit") command.basis = value("basis");
    if (mode === "review_restore") Object.assign(command, { exclusionId: value("exclusion"), basis: value("basis") });
    if (mode === "transfer" || mode === "decline") command.reason = value("reason");
    if (value("actionTitle")) {
      const kind = value("kind");
      if (kind === "对客承诺" && !value("promise")) { setMessage("请填写对客承诺依据"); return; }
      if (!value("due")) { setMessage("请填写行动期限"); return; }
      command.next = { kind, title: value("actionTitle"), waitFor: value("wait"), dueAt: asChinaTime(value("due")),
        evidence: value("promise") || undefined };
    }
    const payload = mode === "assign" && assignment ? {
      type: mode, customerId: assignment.customerId, sourceLeadId: value("sourceLead"),
      assigneeId: value("target"), title: value("title"), summary: value("summary"),
    } : matter && { id: matter.id, revision: matter.revision, command };
    if (!payload) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/followups/sales-matters", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message || "保存失败");
        if (response.status === 409) {
          if (mode === "correct_customer" || mode === "project_locations") setMode(null);
          router.refresh();
        }
        return;
      }
      setMode(null);
      if (["link", "review_return", "review_submit", "review_complete", "create_customer"].includes(mode)) setFilter("全部");
      setMessage(`${mode === "link" ? linkLabel : commands[mode]} · 已保存`);
      router.refresh();
    } catch {
      setMessage("保存结果待核，请刷新事项后重试。");
    } finally {
      setBusy(false);
    }
  }
  const start = (next: Mode) => { setMode(next); setMessage(""); };
  const button = (next: Mode, primary = false) =>
    <button type="button" className={primary ? styles.primary : styles.button} disabled={busy} onClick={() => start(next)}>{next === "link" ? linkLabel : commands[next]}</button>;
  const title = compact ? "客户采购事项" : manager ? "团队采购事项" : "销售事项工作台";
  return <section id={teamWorkbench ? "team-sales-matters" : compact ? undefined : "sales-matters"} className={styles.panel} aria-label={title}>
    <header className={styles.header}>
      <div><h2>{title}</h2>
        <p>{teamWorkbench ? "核对待核客户，查看首联依据、跟进记录和待办期限" : "按具体采购需求查看接手、首联和后续行动"}</p></div>
      <div className={styles.headerActions}>
        <span className={styles.count}>{data.matters.length} 项采购</span>
        {canIntake && !history && <button type="button" className={styles.primary} onClick={() => setIntake(open => !open)}
          aria-expanded={intake}>补记直收事项</button>}
      </div>
    </header>
    {(intake || history) && <SalesMatterIntake history={history} matters={data.matters} onCancel={() => setIntake(false)}
      onSaved={(id, result) => {
        setIntake(false);
        open(id);
        setFilter("全部");
        setMessage(result);
        if (history) router.replace(`/dashboard?view=workbench&matter=${id}`, { scroll: false });
        else router.refresh();
      }} />}
    {assignment && <div className={styles.buttons}>{button("assign", true)}</div>}
    {mode === "assign" && assignment && <form className={styles.form} onSubmit={submit}>
      <label>已归档询盘<select name="sourceLead" required>{assignment.sources.map(source =>
        <option key={source.id} value={source.id}>{source.title}</option>)}</select></label>
      <label>经办业务员<select name="target" required>{data.people.map(person =>
        <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      <label className={styles.wide}>采购事项名称<input name="title" required maxLength={140} /></label>
      <label className={styles.wide}>采购需求摘要<textarea name="summary" required maxLength={1000} /></label>
      <div className={`${styles.buttons} ${styles.wide}`}><button className={styles.primary} type="submit" disabled={busy}>确认指派</button>
        <button className={styles.button} type="button" disabled={busy} onClick={() => setMode(null)}>取消</button></div>
    </form>}
    {!compact && <nav className={styles.filters} aria-label="事项工作队列">{counts.map(item =>
      <button key={item.label} type="button" aria-pressed={filter === item.label} disabled={busy} onClick={() => {
        setFilter(item.label);
        if (matter && !item.predicate(matter)) open("");
      }}>
        {item.label} <b>{data.matters.filter(item.predicate).length}</b>
      </button>)}</nav>}
    <div className={styles.list}>
      {!listed.length && <p className={styles.muted}>当前队列暂无事项。</p>}
      {listed.map(row => {
        const next = openActions(row)[0];
        return <article key={row.id} className={styles.item}>
          <div><span className={styles.tag}>{row.incoming ? "待我接任" : status(row)}</span>
            {row.proposed && <span className={styles.warning}>改派待确认</span>}
            {row.unverified && <span className={styles.warning}>客户身份待核</span>}
            {row.reviewState && <span className={styles.warning}>{row.reviewState === "returned" ? "待业务员补依据" : row.reviewState === "excluded" ? "继续核实客户" : row.reviewState === "restored" ? "已撤销排除，待关联" : "待运营复核"}</span>}
            <h3>{row.title}</h3><p>{row.customer} · 当前经办 {row.assignee}</p>
            {row.project && <p>所属项目 {row.project.title}</p>}
            {row.emailEvents.some(entry => entry.requests.some(request => !request.recorded)) &&
              <p className={styles.warning}>邮件中有客户要求待核对</p>}
            {next && <p>下一步 {next.title} · {format(next.dueAt)}</p>}</div>
          <button type="button" className={styles.button} aria-expanded={selected === row.id}
            onClick={() => open(selected === row.id ? "" : row.id)}>{selected === row.id ? "收起事项" : "查看事项"}<span className={styles.sr}> {row.title}</span></button>
        </article>;
      })}
    </div>
    {message && <p className={styles.notice} role="status">{message}</p>}
    {matter && <div className={styles.detail} aria-label="事项详情">
      <header><div><span className={styles.tag}>{status(matter)}</span>
        {matter.unverified && <span className={styles.warning}>客户身份待核</span>}
        {matter.reviewState && <span className={styles.warning}>{matter.reviewState === "returned" ? "待业务员补依据" : matter.reviewState === "excluded" ? "继续核实客户" : matter.reviewState === "restored" ? "已撤销排除，待关联" : "待运营复核"}</span>}
        <h3>{matter.title}</h3><p>{matter.summary}</p></div>
        {matter.customerHref && !compact && <Link href={matter.customerHref}>打开客户档案 →</Link>}</header>
      {(matter.counterparty || matter.contactEmail) && <p>
        直收联系人 {matter.counterparty}{matter.counterparty && matter.contactEmail ? " · " : ""}{matter.contactEmail}
      </p>}
      <dl className={styles.facts}>
        <div><dt>客户长期负责人</dt><dd>{matter.owner || "客户待核"}</dd></div>
        <div><dt>本事项当前经办</dt><dd>{matter.assignee}</dd></div>
        <div><dt>首次实际联系</dt><dd>{matter.firstAt ? format(matter.firstAt) : "尚未登记"}</dd></div>
        {matter.firstEmailAt && <div><dt>核实对客邮件回复</dt><dd>{format(matter.firstEmailAt)}</dd></div>}
        {matter.response && <>
          <div><dt>邮箱收件（北京时间）</dt><dd>{format(matter.response.received)}</dd></div>
          <div><dt>24 小时响应时限（北京时间）</dt><dd>{format(matter.response.deadline)}</dd></div>
        </>}
        {matter.project && <div><dt>所属项目</dt><dd>{!compact && matter.customerHref ?
          <Link href={`${matter.customerHref}?project=${matter.project.id}`}>{matter.project.title}</Link> : matter.project.title}</dd></div>}
        {matter.project && <div><dt>项目落地国家或地区</dt><dd>
          {matter.project.locations.length ? matter.project.locations.map(location => location.country).join("、") : "待核实"}
        </dd></div>}
      </dl>
      {matter.response?.pending && <p className={styles.muted}>
        {matter.response.workReminder ? `按工作时段提醒 ${format(matter.response.workReminder)}（北京时间）` : "工作日历待配置或覆盖不足"}
        {matter.response.coverage === "untracked" && " · 经办邮箱的发件覆盖待核对"}
        {matter.response.coverage === "failed" && " · 对客发件已退回，请核对重发情况"}
        {matter.response.coverage === "not_found" && " · 已采集邮件中尚未发现对应回复"}
      </p>}
      {matter.response?.customerDeadline && <p className={styles.muted}>
        {matter.response.customerDeadline.priority && <strong>优先 · </strong>}
        客户明确截止 {format(matter.response.customerDeadline.at)}（北京时间） · {matter.response.customerDeadline.evidence}
      </p>}
      {matter.response?.due && <p className={styles.notice}>响应提醒已到</p>}
      {matter.project?.locations.map(location => <p key={location.country} className={styles.muted}>
        {location.country} · 落地依据 {location.basis}
        {location.href && <> · <Link prefetch={false} href={withMailReturn(location.href, returnToMatter)}>查看落地国家原件</Link></>}
      </p>)}
      {matter.project?.locationConflict && <p className={styles.notice}>
        项目落地国家待核。已关联的邮件含有冲突或不明确的落地国家。
        {matter.project.locationSources.map(source => <span key={source.href}>
          {" · "}<Link prefetch={false} href={withMailReturn(source.href, returnToMatter)}>{source.label}</Link>
        </span>)}
      </p>}
      {matter.project?.sale && <p className={styles.notice}>
        已成交 · {matter.project.sale.source} · {matter.project.sale.reference} · 成交时间 {format(matter.project.sale.concludedAt)}
        {" · "}{matter.project.sale.confirmedBy} 于 {format(matter.project.sale.confirmedAt)} 核实
      </p>}
      {matter.proposed && <p className={styles.notice}>
        {matter.proposed} 待确认接任。当前仍由 {matter.assignee} 负责，原期限继续计时。{matter.reason}
      </p>}
      {matter.reviewState && matter.reviewState !== "excluded" && matter.reviewState !== "restored" && <p className={styles.notice}>
        {matter.reviewState === "returned" ? "运营退回原因" : "业务员补充依据"}：{matter.reviewNote}
      </p>}
      {matter.unverified && matter.excludedCount > 0 && <p className={styles.notice}>
        已排除 {matter.excludedCount} 个不匹配的客户档案，请继续核实客户身份。原首联和跟进继续保留。
      </p>}
      <div className={styles.buttons}>
        {teamWorkbench && matter.unverified && matter.reviewState !== "returned" && <>{button("link", true)}{button("review_exclude")}{matter.exclusions.length > 0 && button("review_restore")}{button("review_return")}</>}
        {teamWorkbench && matter.unverified && !matter.proposed && <>
          {matter.reviewState === "returned" && button("review_complete", true)}
          {button("create_customer")}
        </>}
        {teamWorkbench && matter.customerCorrectionFrom && button("correct_customer")}
        {matter.customerHref && !matter.proposed && (manager || matter.mine) && <>
          {button("project_create")}{matter.projectOptions.length > 0 && button("project_link")}
        </>}
        {manager && matter.project && !matter.project.sale && button("project_sale")}
        {manager && matter.project && button("project_locations")}
        {matter.incoming && <>{button("takeover", true)}{button("decline")}</>}
        {matter.mine && (!matter.acceptedAt && !matter.firstAt ? button("accept", true) : <>
          {button(matter.firstAt ? "follow" : "first", true)}
          {button("action")}
          {matter.reviewState === "returned" && button("review_submit", true)}
          {matter.unverified && !matter.reviewState && button("link")}
          {!matter.unverified && !matter.proposed && data.people.length > 0 && button("transfer")}
        </>)}
      </div>
      {mode && mode !== "assign" && <form className={styles.form} key={`${matter.id}-${mode}-${mode === "correct_customer" ? matter.revision : ""}`} onSubmit={submit}>
        <h4>{mode === "link" ? linkLabel : commands[mode]}</h4>
        {(mode === "first" || mode === "follow") && <>
          <label>实际发生时间（北京时间）<input name="occurred" type="datetime-local" required defaultValue={format(new Date().toISOString()).replace(" ", "T")} /></label>
          <label>沟通渠道<select name="channel">{contactChannels.map(channel => <option key={channel}>{channel}</option>)}</select></label>
          <label className={styles.wide}>沟通结果<textarea name="note" required maxLength={1000} /></label>
          <label className={styles.wide}>沟通依据<input name="evidence" required maxLength={500} placeholder="已发邮件、对话或电话纪要" /></label>
          {mode === "follow" && <label className={styles.wide}>本次完成的行动<select name="completes"><option value="">本次不结清行动</option>
            {openActions(matter).map(action => <option key={action.id} value={action.id}>{action.title}</option>)}</select></label>}
        </>}
        {(mode === "first" || mode === "follow" || mode === "action") && <fieldset className={styles.wide}>
          <legend>{mode === "action" ? "安排具体行动" : "下一行动（选填）"}</legend>
          <label>行动内容<input name="actionTitle" required={mode === "action"} maxLength={140} /></label>
          <label>行动类型<select name="kind">{types.map(type => <option key={type}>{type}</option>)}</select></label>
          <label>等谁<select name="wait">{["我方", "客户", "内部技术"].map(value => <option key={value}>{value}</option>)}</select></label>
          <label>行动期限（北京时间）<input name="due" type="datetime-local" required={mode === "action"} /></label>
          <label>对客承诺依据<input name="promise" maxLength={500} placeholder="选择对客承诺时填写" /></label>
        </fieldset>}
        {mode === "transfer" && <label>接任人<select name="target" required>{data.people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>}
        {mode === "project_create" &&
          <label>工厂项目名称<input name="projectTitle" required maxLength={140} /></label>
        }
        {(mode === "project_create" || mode === "project_locations") && <>
          <label>项目落地国家或地区<input name="projectCountries" maxLength={320} placeholder="多个国家用逗号分隔"
            defaultValue={mode === "project_locations" ? matter.project?.formCountries.join("、") : undefined} />
            <span>{mode === "project_create" ? "留空时尝试读取采购原信明确注明的落地国家。" : "留空将项目标为国家待核。"}</span>
          </label>
          <label className={styles.wide}>落地依据<input name="locationBasis" required={mode === "project_locations"} maxLength={500} /></label>
        </>}
        {mode === "project_link" && <label>所属项目<select name="projectId" required defaultValue="">
          <option value="" disabled>请选择该客户的已核实项目</option>
          {matter.projectOptions.map(project => <option key={project.id} value={project.id}>{project.title} #{project.id}</option>)}
        </select></label>}
        {(mode === "project_create" || mode === "project_link") &&
          <label className={styles.wide}>事项归入项目的依据<textarea name="basis" required maxLength={500} /></label>}
        {mode === "project_sale" && matter.project && <>
          <input type="hidden" name="projectId" value={matter.project.id} />
          <label>成交凭据类型<select name="saleSource" required defaultValue="">
            <option value="" disabled>请选择凭据</option>
            {["已签合同", "已接受的采购订单", "到账凭据"].map(source => <option key={source}>{source}</option>)}
          </select></label>
          <label>实际成交时间（北京时间）<input name="saleAt" type="datetime-local" required /></label>
          <label className={styles.wide}>凭据编号或可核查出处<textarea name="basis" required maxLength={500} /></label>
        </>}
        {(mode === "link" || mode === "review_exclude" || mode === "review_complete") && <MatterCustomerField initialKeyword={teamWorkbench ? matter.contactEmail ?? "" : ""} />}
        {mode === "create_customer" && <>
          <p className={`${styles.wide} ${styles.notice}`}>请填写已核实的采购主体和邮箱。建档前会检查现有客户和联系人。核验通过后将新档案关联到本事项，客户负责人为当前经办人。</p>
          <label>核实后的公司全称<input name="companyName" required maxLength={128} /></label>
          <label>核实后的联系人邮箱<input type="email" name="email" required maxLength={128} /></label>
          <label>联系人姓名<input name="contactName" maxLength={128} /></label>
          <label>国家或地区<input name="country" maxLength={64} /></label>
          <label className={styles.wide}>新客户核验依据<textarea name="basis" required maxLength={500} /></label>
        </>}
        {(mode === "review_complete" || mode === "create_customer") &&
          <label className={styles.wide}>独立证据来源<input name="source" required maxLength={140} /></label>}
        {mode === "correct_customer" && <>
          <p className={`${styles.wide} ${styles.notice}`}>当前关联 <strong>{matter.customer}</strong>。请选择核实后的正确档案。此次更正只移动本事项，原沟通记录、行动和期限继续沿用。</p>
          <label className={styles.wide}>误关联原因<textarea name="reason" required maxLength={500} /></label>
          <MatterCustomerField omitCustomerId={matter.customerCorrectionFrom ?? undefined} />
        </>}
        {mode === "review_restore" && <>
          <label className={styles.wide}>要重新核实的排除记录<select name="exclusion" required defaultValue="">
            <option value="" disabled>请选择排除记录</option>
            {matter.exclusions.map(item => <option key={item.id} value={item.id}>{item.name} · {item.note}</option>)}
          </select></label>
          <label className={styles.wide}>重新核实依据<textarea name="basis" required maxLength={500} /></label>
          <p className={styles.wide}>撤销排除后仍需单独核对并关联客户档案，原排除记录会保留。</p>
        </>}
        {mode === "review_return" && <label className={styles.wide}>退回原因及需要补充的依据<textarea name="reason" required maxLength={500} /></label>}
        {mode === "review_submit" && <label className={styles.wide}>补充依据及核对说明<textarea name="basis" required maxLength={500} /></label>}
        {(mode === "transfer" || mode === "decline") && <label className={styles.wide}>原因<textarea name="reason" required maxLength={500} /></label>}
        {mode === "takeover" && <p className={styles.wide}>确认后接手本事项及其未办的对客行动，客户主责、首联记录及期限继续保留。</p>}
        {mode === "accept" && <p className={styles.wide}>接手后请联系客户，再登记实际首联。</p>}
        <div className={`${styles.buttons} ${styles.wide}`}><button className={styles.primary} type="submit" disabled={busy}>{busy ? "保存中…" : mode === "correct_customer" ? "确认更正" : "确认保存"}</button>
          <button className={styles.button} type="button" disabled={busy} onClick={() => setMode(null)}>取消</button></div>
      </form>}
      <h4>待办与承诺</h4>
      {!matter.actions.length && <p className={styles.muted}>暂无行动。</p>}
      <ul className={styles.activity}>{matter.actions.map(action => <li key={action.id} data-action={action.title}>
        <b>{action.title}</b> <span className={styles.tag}>{action.verifiedDelivery ? "已完成 · 已核实发件" : action.done ? "已完成" : action.kind}</span>
        <p>负责人 {action.owner} · 等待 {action.waitFor} · 到期 {format(action.dueAt)}</p>
        {action.originalDueAt !== action.dueAt && <p>原期限 {format(action.originalDueAt)}</p>}
        {action.evidence && <p>对客依据 {action.evidence}</p>}
        {action.verifiedDelivery && <p>发件时间 {format(action.verifiedDelivery.at)}
          {action.verifiedDelivery.file && <> · <Link prefetch={false}
            href={withMailReturn(action.verifiedDelivery.file.href, returnToMatter)}>{action.verifiedDelivery.file.name}</Link></>}
        </p>}
        {action.verifiedDelivery?.feedback && <p>
          {action.verifiedDelivery.feedback.kind === "receipt" ? "客户明确收讫" : "客户反馈需重发"}
          {" · "}{format(action.verifiedDelivery.feedback.at)}
        </p>}
      </li>)}</ul>
      {!matter.incoming && <><h4>沟通与流转记录</h4>
        {matter.legacyHref ? <Link href={matter.legacyHref}>查看已接续的原首联任务</Link>
          : matter.legacyTaskId && <p>已接续历史首联</p>}
        {matter.emailEvents.length > 0 && <ul className={styles.activity} aria-label="同一原信的往来邮件">
          {matter.emailEvents.map(entry => <li key={entry.id}>
            <b>{entry.direction === "customer" ? "客户来信" : entry.direction === "bounce" ? "退信通知" :
              entry.attachmentResend ? "退信后重发（按原文核对）" : entry.deliveryFailed ? "对客发件已退回" : "对客邮件回复"}</b>
            <small>{format(entry.at)} · {entry.viaForward ? "运营转发后的对客往来" : "邮件原件证据"}</small>
            {entry.signal && <p>{entry.actionRecorded ? "人工确认已登记行动" :
              entry.signal === "change" ? "待核对：客户提出参数、图纸或规格变更" : "待核对：信中提到后续提供报价、方案或图纸"}</p>}
            {entry.href && <Link prefetch={false} href={withMailReturn(entry.href, returnToMatter)}>查看往来原件</Link>}
            {entry.requests.map(request => <div key={request.key}>
              <p>{request.title} · {request.recorded ? "已登记行动" : "请结合后续往来核对"}</p>
              {matter.mine && (matter.acceptedAt || matter.firstAt) && !request.recorded && <details>
                <summary>登记这项客户要求</summary>
                <form className={styles.form} onSubmit={event => submit(event, "confirm_mail_action", request.key)}>
                  <label>行动内容<input name="actionName" defaultValue={request.title} maxLength={140} required /></label>
                  <label>行动期限（北京时间）<input type="datetime-local" name="actionDue" required /></label>
                  <button className={styles.primary} type="submit" disabled={busy}>确认邮件行动</button>
                </form>
              </details>}
            </div>)}
            {entry.feedback?.confirmed && <p>{entry.feedback.kind === "receipt" ? "已核实客户收讫" : "已核实重发反馈"}</p>}
            {entry.feedback && !entry.feedback.confirmed && matter.mine && (matter.acceptedAt || matter.firstAt) && <details>
              <summary>{entry.feedback.kind === "receipt" ? "待核对客户收讫" : "待核对客户重发反馈"}</summary>
              <p>对应发件 {entry.feedback.file}</p>
              <form className={styles.form} onSubmit={event => submit(event, "confirm_mail_feedback", entry.evidenceKey)}>
                {entry.feedback.kind === "resend" &&
                  <label>重发期限（北京时间）<input type="datetime-local" name="resendDue" required /></label>}
                <button className={styles.primary} type="submit" disabled={busy}>
                  {entry.feedback.kind === "receipt" ? "核实客户收讫" : "核实反馈并新增重发待办"}
                </button>
              </form>
            </details>}
            {entry.deliveredFileCount > 0 && <p>已发现对客发件文件 {entry.deliveredFileCount} 件</p>}
            {entry.deliveredFiles.length > 0 && <ul aria-label="对客发件文件">{entry.deliveredFiles.map(file => <li key={file.key}>
              <Link prefetch={false} href={withMailReturn(file.href, returnToMatter)}>{file.name}</Link>
              <span> · {file.kind}{file.recorded && " · 已用于核实承诺"}</span>
              {matter.mine && (matter.acceptedAt || matter.firstAt) && !file.recorded && file.eligibleActions.length > 0 && <details>
                <summary>核实此文件完成的承诺</summary>
                <form className={styles.form} onSubmit={event => submit(event, "confirm_mail_delivery", file.key)}>
                  <label>本文件对应的承诺<select name="deliveryAction" required defaultValue="">
                    <option value="" disabled>请选择本次完成的一项承诺</option>
                    {file.eligibleActions.map(action => <option key={action.id} value={action.id}>{action.title}</option>)}
                  </select></label>
                  <button className={styles.primary} type="submit" disabled={busy}>确认完成所选承诺</button>
                </form>
              </details>}
            </li>)}</ul>}
            {matter.mine && (matter.acceptedAt || matter.firstAt) && entry.href && entry.signal && !entry.actionRecorded && <details>
              <summary>核对后新增行动</summary>
              <form className={styles.form} onSubmit={event => submit(event, "confirm_mail_action", entry.evidenceKey)}>
                <label>行动内容<input name="actionName" maxLength={140} required /></label>
                <label>行动期限（北京时间）<input type="datetime-local" name="actionDue" required /></label>
                <button className={styles.primary} type="submit" disabled={busy}>确认邮件行动</button>
              </form>
            </details>}
          </li>)}
        </ul>}
        <ul className={styles.activity}>{matter.events.map(entry =>
        <li key={entry.id}><b>{eventNames[entry.kind] || entry.kind}</b>
          {entry.customerChange && <p>{entry.customerChange.from} → {entry.customerChange.to}</p>}
          <p>{entry.note}</p>
          <small>{entry.actor}{entry.at ? ` · ${format(entry.at)}` : " · 实际时间未记录"}{entry.channel && ` · ${entry.channel}`} · 登记于 {format(entry.recordedAt)}</small>
          {entry.evidence && (entry.kind === "first" ? <details className={styles.proof}>
            <summary>查看首联依据</summary>
            <p>{entry.evidence}</p>
          </details> : <p>依据 {entry.evidence}</p>)}
        </li>)}</ul></>}
    </div>}
  </section>;
}
