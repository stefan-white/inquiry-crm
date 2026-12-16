"use client";

import { useState } from "react";
import Link from "next/link";
import { Alert, Button, Checkbox, Descriptions, Form, Input, Modal, Select, Space, Spin } from "antd";
import { WebsiteCustomerInput, canonicalCustomerInput, type WebsiteCustomerData } from "@/lib/website-customer-input";

type Receipt = { operationKey: string; reviewerId: string; leadId: string; customerId: string; customerName: string; confirmedInput: WebsiteCustomerData };
type Detail = { reviewerId: string; lead: { id: string; title: string; companyName: string | null; contactName: string | null;
  email: string | null; phone: string | null }; siteKey: string; qualification: { version: number; outcome: string; reason: string | null };
  customer: { id: string; customerName: string } | null; operation: Receipt | null; conversion: Receipt | null;
  candidates: { id: string; customerName: string; companyName: string | null }[]; candidateLimitReached: boolean };
type Pending = { reviewerId: string; input: WebsiteCustomerData };
type Values = { mode: "create" | "link"; companyName: string; contactName: string; email: string; phone: string;
  customerId: string; identityEvidence: string; confirmIdentity: boolean };
const errors: Record<string, string> = {
  human_authentication_required: "请先登录 CRM。", reviewer_unavailable: "当前账号不可操作，请核对账号状态。",
  historical_owner: "该历史账号保留原有客户，请交给在岗负责人新建档案。",
  reviewer_changed: "登录账号发生变化，请切回原账号核对本次提交。",
  website_conversion_not_accessible: "当前账号不是这条询盘的负责账号，请核对分配。",
  website_source_requires_backfill: "网站来源还需核对，暂不能建档。",
  review_version_conflict: "人工审核已更新，请重新核对最新判断。",
  human_qualification_required: "请先在网站人工审核中确认这是一条有效询盘。",
  existing_customer_candidate: "找到相同公司或联系方式的客户，请核对后关联已有客户。",
  customer_matching_requires_owner_review: "匹配到需核对归属的既有客户，请由管理员处理，暂不能新建。",
  customer_not_accessible: "目标客户已移出、归属变化或不可访问，请由管理员核对。",
  website_lead_already_linked: "这条询盘已有客户，请重新打开核对。",
  conversion_binding_conflict: "询盘与客户的关联状态存在冲突，请由管理员核对。",
  conversion_operation_conflict: "提交记录存在冲突，请保留本页并由管理员核对。",
  invalid_payload: "资料不完整，请填写真实公司、联系人、联系方式和确认依据。",
};
const key = (id: string, who: string) => `crm:website-customer:${who}:${id}`;
function validPending(value: unknown, who: string): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending;
  return p.reviewerId === who && WebsiteCustomerInput.safeParse(p.input).success && p.input.expectedReviewerId === who;
}
export default function WebsiteLeadCustomer({ leadId, onSaved }: { leadId: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null), [pending, setPending] = useState<Pending | null>(null);
  const [blocked, setBlocked] = useState(false), [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [form] = Form.useForm<Values>(); const mode = Form.useWatch("mode", form);
  const url = `/api/website-leads/${leadId}/customer`;
  async function read(operationKey?: string, query?: string): Promise<Detail> {
    const p = new URLSearchParams(); if (operationKey) p.set("operationKey", operationKey); if (query) p.set("search", query);
    const res = await fetch(url + (p.size ? `?${p}` : ""), { cache: "no-store" }); const v = await res.json();
    if (!res.ok || !v.ok) throw new Error(errors[v.error] || "暂时无法读取建档状态，请稍后核对。");
    return v;
  }
  function clear(attempt: Pending) {
    try { sessionStorage.removeItem(key(leadId, attempt.reviewerId)); setPending(null); }
    catch { setBlocked(true); throw new Error("CRM 状态已确认，但本页提交记录无法清除，请重新打开核对。"); }
  }
  function matches(op: Receipt, attempt: Pending) {
    return op.reviewerId === attempt.reviewerId && op.leadId === leadId && op.operationKey === attempt.input.operationKey
      && canonicalCustomerInput(op.confirmedInput) === canonicalCustomerInput(attempt.input);
  }
  async function reconcile(attempt: Pending) {
    const latest = await read(attempt.input.operationKey); setDetail(latest);
    if (latest.reviewerId !== attempt.reviewerId) throw new Error(errors.reviewer_changed);
    if (latest.operation) {
      if (!matches(latest.operation, attempt)) throw new Error(errors.conversion_operation_conflict);
      clear(attempt); onSaved(); setNotice("已核对：客户关联已保存到 CRM，可打开客户登记跟进。");
    } else if (latest.customer || latest.qualification.version !== attempt.input.expectedVersion) {
      clear(attempt); setNotice("本次提交未保存；关联或审核状态已变化，请核对当前状态。");
    } else setNotice("尚未查到本次收据，原资料已保留；可按原内容重试。");
  }
  async function show() {
    setOpen(true); setBusy(true); setNotice(""); setPending(null); setDetail(null); setBlocked(false); setSearch(""); form.resetFields();
    try {
      const latest = await read(); setDetail(latest);
      form.setFieldsValue({ companyName: latest.lead.companyName || "", contactName: latest.lead.contactName || "",
        email: latest.lead.email || "", phone: latest.lead.phone || "" });
      let saved;
      try { saved = sessionStorage.getItem(key(leadId, latest.reviewerId)); }
      catch { setBlocked(true); throw new Error("浏览器无法保留提交记录，暂不能建档；请允许本页会话存储。"); }
      if (saved) {
        let attempt; try { attempt = JSON.parse(saved); } catch { attempt = null; }
        if (!validPending(attempt, latest.reviewerId)) { setBlocked(true); throw new Error("待核对提交无法解析，请保留记录并联系管理员。"); }
        setPending(attempt); form.setFieldsValue(attempt.input); await reconcile(attempt);
      }
    } catch (e) { setNotice(e instanceof Error ? e.message : "读取失败，请稍后核对。"); }
    finally { setBusy(false); }
  }
  async function send(attempt: Pending) {
    setBusy(true); setNotice("");
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attempt.input) });
      const v = await res.json();
      if (!res.ok || !v.ok) {
        // These explicit transaction failures cannot have committed this attempt.
        if (["invalid_payload", "review_version_conflict", "human_qualification_required", "existing_customer_candidate", "customer_matching_requires_owner_review"].includes(v.error)) {
          clear(attempt); setDetail(await read());
          setNotice(errors[v.error]); return;
        }
        setNotice((errors[v.error] || "提交结果尚未确认。") + " 请核对提交结果，原资料已保留。"); return;
      }
      if (!v.operation || !matches(v.operation, attempt)) { setNotice(errors.conversion_operation_conflict); return; }
      clear(attempt); onSaved(); setNotice("客户关联已保存到 CRM，可打开客户登记跟进。");
      try { setDetail(await read()); } catch { setNotice("客户关联已保存；最新状态读取失败，请重新打开核对。"); }
    } catch { setNotice("提交结果尚未确认，原资料已保留。请核对提交结果。"); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!detail || blocked || busy) return;
    if (pending) { await send(pending); return; }
    let values; try { values = await form.validateFields(); } catch { return; }
    const common = { expectedReviewerId: detail.reviewerId, expectedVersion: detail.qualification.version,
      operationKey: `customer:${crypto.randomUUID()}`, mode: values.mode, confirmIdentity: values.confirmIdentity, identityEvidence: values.identityEvidence };
    const parsed = WebsiteCustomerInput.safeParse(values.mode === "link" ? { ...common, customerId: values.customerId } : {
      ...common, companyName: values.companyName, contactName: values.contactName, email: (values.email || "").trim(), phone: values.phone || "" });
    if (!parsed.success) { setNotice(errors.invalid_payload); return; }
    const attempt = { reviewerId: detail.reviewerId, input: parsed.data };
    try { sessionStorage.setItem(key(leadId, detail.reviewerId), JSON.stringify(attempt)); }
    catch { setBlocked(true); setNotice("无法保留提交记录，尚未提交。请允许会话存储后重新打开。"); return; }
    setPending(attempt); await send(attempt);
  }
  async function check() {
    if (!pending || busy) return; setBusy(true);
    try { await reconcile(pending); } catch (e) { setNotice(e instanceof Error ? e.message : "核对失败，请稍后重试。"); }
    finally { setBusy(false); }
  }
  async function find() {
    if (!detail || pending || busy || search.trim().length < 2) return; setBusy(true);
    try { const latest = await read(undefined, search.trim());
      if (latest.reviewerId !== detail.reviewerId) throw new Error(errors.reviewer_changed);
      setDetail(latest); }
    catch (e) { setNotice(e instanceof Error ? e.message : "查询失败。"); } finally { setBusy(false); }
  }
  const eligible = detail?.qualification.outcome === "qualified" && !detail.customer;
  return <>
    <Button type="link" size="small" onClick={show}>网站建档／关联客户</Button>
    <Modal title="网站询盘建档与客户关联" open={open} width={760} onCancel={() => setOpen(false)} maskClosable={false} footer={<Space wrap>
      <Button onClick={() => setOpen(false)}>关闭</Button>
      {pending && <Button loading={busy} onClick={check}>核对提交结果</Button>}
      {(eligible || pending) && <Button type="primary" loading={busy} disabled={blocked || !detail} onClick={submit}>{pending ? "按原内容重试" : "确认客户关联"}</Button>}
    </Space>}>
      <Spin spinning={busy}>
        {notice && <Alert className="mb-4" title={notice} type="info" showIcon />}
        {detail && <>
          <Descriptions bordered size="small" column={1} items={[
            { key: "lead", label: "询盘", children: detail.lead.title }, { key: "site", label: "来源网站", children: detail.siteKey },
            { key: "review", label: "人工审核", children: detail.qualification.version ? `${{ qualified: "有效询盘", pending: "待补资料", disqualified: "无效询盘" }[detail.qualification.outcome] || detail.qualification.outcome} · 第${detail.qualification.version}次` : "尚未人工审核" },
            { key: "reason", label: "审核依据", children: detail.qualification.reason || "尚未填写" },
          ]} />
          {detail.customer ? <Alert className="mt-4" type="success" title={<Link href={`/dashboard/customers/${detail.customer.id}`}>打开客户：{detail.customer.customerName}，登记跟进</Link>} />
            : !eligible ? <Alert className="mt-4" type="info" title="请先在“网站人工审核”中核对原文、保存有效询盘判断，再回来确认客户资料。" /> : <>
            <Form form={form} className="mt-4" layout="vertical" disabled={!!pending || blocked}>
              <Form.Item name="mode" label="处理方式" rules={[{ required: true, message: "请选择新建或关联已有客户" }]}>
                <Select placeholder="核对已有客户后选择" options={[{ value: "create", label: "新建客户" }, { value: "link", label: "关联已有客户" }]} />
              </Form.Item>
              {mode === "create" && <>
                <Form.Item name="companyName" label="确认公司名称" rules={[{ required: true }]}><Input maxLength={128} /></Form.Item>
                <Form.Item name="contactName" label="确认联系人" rules={[{ required: true }]}><Input maxLength={128} /></Form.Item>
                <Form.Item name="email" label="邮箱（与电话至少填一项）"><Input maxLength={128} /></Form.Item>
                <Form.Item name="phone" label="电话"><Input maxLength={64} /></Form.Item>
              </>}
              {mode === "link" && <Form.Item name="customerId" label="已有客户" rules={[{ required: true }]}>
                <Select showSearch optionFilterProp="label" placeholder="从核对后的客户中选择" options={detail.candidates.map(c => ({ value: c.id, label: `${c.customerName}（CRM ${c.id}）` }))} />
              </Form.Item>}
              <Form.Item label="核对已有客户">
                <Space.Compact className="w-full"><Input value={search} onChange={e => setSearch(e.target.value)} maxLength={128} placeholder="公司名或邮箱，至少2个字符" />
                  <Button onClick={find} disabled={!!pending || search.trim().length < 2}>查询</Button></Space.Compact>
                <div className="mt-2 text-sm text-gray-500">{detail.candidates.length ? `当前可核对客户：${detail.candidates.map(c => c.customerName).join("、")}` : "当前未匹配到可关联客户。"}{detail.candidateLimitReached ? "结果较多，请使用公司名查询。" : ""}</div>
              </Form.Item>
              <Form.Item name="identityEvidence" label="公司与联系人确认依据／关联依据" rules={[{ required: true, min: 3 }]}>
                <Input.TextArea rows={3} maxLength={1000} placeholder="例如客户邮件签名、客户官网或已有客户记录；不确定时先保留待补资料" />
              </Form.Item>
              <Form.Item name="confirmIdentity" valuePropName="checked" rules={[{ validator: (_, v) => v === true ? Promise.resolve() : Promise.reject(new Error("请核对身份与客户归属")) }]}>
                <Checkbox>我已核对公司、联系人及客户归属，确认本次建档或关联</Checkbox>
              </Form.Item>
            </Form>
          </>}
        </>}
      </Spin>
    </Modal>
  </>;
}
