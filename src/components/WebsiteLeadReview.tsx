"use client";

import { useState } from "react";
import { Alert, Button, Descriptions, Form, Input, Modal, Select, Space, Spin, Tag } from "antd";
import dayjs from "dayjs";

type Outcome = "pending" | "qualified" | "disqualified";
type AttributionStatus = "verified" | "unverified" | "conflict";
type Decision = { outcome: Outcome; reason: string; reviewerId: string | null; reviewedAt: string | null; version: number };
type ReviewInput = { operationKey: string; expectedReviewerId: string; expectedVersion: number; outcome: Outcome; reason: string;
  followupNote?: string; attribution?: { status: AttributionStatus; evidence: string } };
type Pending = { reviewerId: string; input: ReviewInput };
type Detail = { ok: true; latestTouch?: { note: string; createdAt: string } | null; reviewerId: string; lead: { id: string; title: string; companyName: string | null;
  contactName: string | null; phone: string | null; email: string | null; country: string | null; remark: string | null };
  source: { siteKey: string; pageUrl: string | null; provenance: string; productId: string | null; caseId: string | null; utm: unknown };
  attribution: { status: string; evidence: string | null }; qualification: Decision; operation: Decision | null };

const labels: Record<string, string> = { pending: "待补资料", qualified: "有效询盘", disqualified: "无效询盘",
  submitted: "提交者声明，未核验", verified: "已核验", unverified: "未核验", conflict: "证据冲突" };
const errors: Record<string, string> = {
  human_authentication_required: "请先登录 CRM，再打开人工审核。",
  reviewer_unavailable: "当前账号不能审核，请核对账号状态。",
  website_lead_not_accessible: "当前账号不能审核这条网站询盘，或该线索已移出。",
  website_source_requires_backfill: "这条旧线索还缺结构化来源，请先由管理员核对来源。",
  review_version_conflict: "其他人已更新审核，请核对最新判断后再提交。",
  review_operation_conflict: "提交记录存在冲突，请保留本页并核对操作记录。",
  reviewer_changed: "登录账号发生变化，请切回原账号核对本次提交。",
};
function storageKey(id: string, reviewer: string) { return `crm:website-review:${reviewer}:${id}`; }
function validPending(value: unknown, reviewer: string): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending, i = p.input;
  return p.reviewerId === reviewer && !!i && i.expectedReviewerId === reviewer && typeof i.operationKey === "string" && /^[A-Za-z0-9:_-]{8,160}$/.test(i.operationKey)
    && Number.isInteger(i.expectedVersion) && i.expectedVersion >= 0 && i.expectedVersion <= 2147483646
    && ["pending", "qualified", "disqualified"].includes(i.outcome) && typeof i.reason === "string" && i.reason.length >= 3 && i.reason.length <= 1000
    && (i.followupNote === undefined || (typeof i.followupNote === "string" && i.followupNote.length > 0 && i.followupNote.length <= 500))
    && (i.attribution === undefined || (i.attribution != null && ["verified", "unverified", "conflict"].includes(i.attribution.status)
      && typeof i.attribution.evidence === "string" && i.attribution.evidence.length >= 3 && i.attribution.evidence.length <= 1000));
}

export default function WebsiteLeadReview({ leadId, onSaved, assessment }: { leadId: string; onSaved?:()=>void; assessment?: import("@/lib/website-ai").WebsiteAssessment | null }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [notice, setNotice] = useState("");
  const [form] = Form.useForm<{ outcome: Outcome; reason: string; followupNote?: string; attributionStatus?: AttributionStatus; attributionEvidence?: string }>();
  const attributionStatus = Form.useWatch("attributionStatus", form);
  const url = `/api/website-leads/${leadId}/qualification`;

  async function read(operationKey?: string): Promise<Detail> {
    const res = await fetch(url + (operationKey ? `?operationKey=${encodeURIComponent(operationKey)}` : ""), { cache: "no-store" });
    const value = await res.json();
    if (!res.ok || !value.ok) throw new Error(errors[value.error] || "暂时无法读取审核记录，请稍后核对。");
    return value;
  }
  function clearSaved(who: string) {
    try { sessionStorage.removeItem(storageKey(leadId, who)); setPending(null); }
    catch { setStorageBlocked(true); throw new Error("CRM 已保存，但本页待核对记录无法清除；请重新打开核对。"); }
  }
  async function reconcile(attempt: Pending) {
    const latest = await read(attempt.input.operationKey);
    setDetail(latest);
    if (latest.reviewerId !== attempt.reviewerId) throw new Error("登录账号发生变化，请切回原账号核对这次提交。");
    if (latest.operation) {
      const receipt = latest.operation;
      if (receipt.reviewerId !== attempt.reviewerId || receipt.version !== attempt.input.expectedVersion + 1
        || receipt.outcome !== attempt.input.outcome || receipt.reason !== attempt.input.reason) {
        throw new Error("提交内容与收据不一致，请保留记录并联系管理员核对。");
      }
      clearSaved(attempt.reviewerId); form.resetFields();
      setNotice("已核对：本次审核已保存到 CRM。"); onSaved?.();
    } else if (latest.qualification.version !== attempt.input.expectedVersion) {
      // With a changed committed version and no receipt for this operation,
      // its original expected-version transaction can no longer commit.
      clearSaved(attempt.reviewerId); form.resetFields();
      setNotice("本次提交未保存，审核版本已变化。请核对最新判断后重新填写。");
    } else {
      setPending(attempt);
      setNotice("尚未查到本次提交收据。内容已保留，可按原内容重试；重试会使用同一提交记录。");
    }
  }
  async function show() {
    setOpen(true); setBusy(true); setNotice(""); setDetail(null); setPending(null); setStorageBlocked(false); form.resetFields();
    try {
      const latest = await read(); setDetail(latest);
      let saved: string | null;
      try { saved = sessionStorage.getItem(storageKey(leadId, latest.reviewerId)); }
      catch { setStorageBlocked(true); throw new Error("浏览器无法保留提交记录，暂不能审核；请允许本页会话存储后重试。"); }
      if (saved) {
        let attempt: unknown;
        try { attempt = JSON.parse(saved); } catch { attempt = null; }
        if (!validPending(attempt, latest.reviewerId)) {
          setStorageBlocked(true); throw new Error("本页有无法解析的待核对提交，请先由管理员核对操作记录。");
        }
        setPending(attempt); form.setFieldsValue({ outcome: attempt.input.outcome, reason: attempt.input.reason, followupNote: attempt.input.followupNote,
          attributionStatus: attempt.input.attribution?.status, attributionEvidence: attempt.input.attribution?.evidence });
        await reconcile(attempt);
      }
    } catch (error) { setNotice(error instanceof Error ? error.message : "读取失败，请稍后核对。"); }
    finally { setBusy(false); }
  }
  async function send(attempt: Pending) {
    setBusy(true); setNotice("");
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attempt.input) });
      const value = await res.json();
      if (!res.ok || !value.ok) {
        setNotice((errors[value.error] || "提交结果尚未确认。") + " 请点击“核对提交结果”，原内容已保留。");
        return;
      }
      if (value.qualification?.reviewerId !== attempt.reviewerId || value.qualification?.version !== attempt.input.expectedVersion + 1
        || value.qualification?.outcome !== attempt.input.outcome || value.qualification?.reason !== attempt.input.reason) {
        setNotice("提交收据未与原内容匹配，请点击“核对提交结果”。"); return;
      }
      clearSaved(attempt.reviewerId); form.resetFields(); setNotice("审核已保存到 CRM。"); onSaved?.();
      try { setDetail(await read()); } catch { setNotice("审核已保存到 CRM；最新页面状态读取失败，请重新打开核对。"); }
    } catch (error) {
      setNotice(error instanceof Error && storageBlocked ? error.message : "提交结果尚未确认，原内容已保留。请点击“核对提交结果”。");
    } finally { setBusy(false); }
  }
  async function submit() {
    if (!detail || storageBlocked || busy) return;
    if (pending) { await send(pending); return; }
    let values;
    try { values = await form.validateFields(); } catch { return; }
    const input: ReviewInput = { operationKey: `review:${crypto.randomUUID()}`, expectedReviewerId: detail.reviewerId, expectedVersion: detail.qualification.version,
      outcome: values.outcome, reason: values.reason.trim(),
      ...(values.followupNote?.trim() && { followupNote: values.followupNote.trim() }),
      ...(values.attributionStatus ? { attribution: { status: values.attributionStatus, evidence: values.attributionEvidence!.trim() } } : {}) };
    const attempt = { reviewerId: detail.reviewerId, input };
    try { sessionStorage.setItem(storageKey(leadId, detail.reviewerId), JSON.stringify(attempt)); }
    catch { setStorageBlocked(true); setNotice("无法保留提交记录，尚未提交。请允许本页会话存储后重新打开。"); return; }
    setPending(attempt); await send(attempt);
  }
  async function check() {
    if (!pending || busy) return;
    setBusy(true);
    try { await reconcile(pending); } catch (error) { setNotice(error instanceof Error ? error.message : "无法核对提交结果，请稍后重试。"); }
    finally { setBusy(false); }
  }
  return <>
    <Button type="link" size="small" onClick={show}>网站人工审核</Button>
    <Modal title="网站询盘人工审核" open={open} width={820} onCancel={() => setOpen(false)} maskClosable={false}
      footer={<Space wrap>
        <Button onClick={() => setOpen(false)}>关闭</Button>
        {pending && <Button loading={busy} onClick={check}>核对提交结果</Button>}
        <Button type="primary" loading={busy} disabled={!detail || storageBlocked} onClick={submit}>
          {pending ? "按原内容重试" : "保存人工审核"}
        </Button>
      </Space>}>
      <Spin spinning={busy}>
        {notice && <Alert className="mb-4" type="info" showIcon title={notice} />}
        {detail && <>
          <Descriptions column={2} size="small" bordered items={[
            { key: "title", label: "线索", children: detail.lead.title, span: 2 },
            { key: "company", label: "公司", children: detail.lead.companyName || "待补资料" },
            { key: "contact", label: "联系人", children: detail.lead.contactName || "待补资料" },
            { key: "phone", label: "电话", children: detail.lead.phone || "未提供" },
            { key: "email", label: "邮箱", children: detail.lead.email || "未提供" },
            { key: "site", label: "来源网站", children: detail.source.siteKey },
            { key: "original", label: "来源证据", children: detail.source.provenance === "legacy_backfill" ? "历史备注回填，原始提交未核验" : "网站提交记录，身份待核验" },
            { key: "page", label: "来源页面", span: 2, children: detail.source.pageUrl || "未提供" },
            { key: "utm", label: "营销参数", span: 2, children: detail.source.utm && typeof detail.source.utm === "object" && Object.keys(detail.source.utm).length ? JSON.stringify(detail.source.utm) : "未提供" },
            ...(detail.latestTouch ? [{ key: "touch", label: "最近跟进", span: 2, children: dayjs(detail.latestTouch.createdAt).format("YYYY-MM-DD HH:mm") + " · " + detail.latestTouch.note }] : []),
            { key: "result", label: "当前人工判断", children: <Tag>{detail.qualification.version ? labels[detail.qualification.outcome] : "尚未审核"}</Tag> },
            { key: "time", label: "审核时间", children: detail.qualification.reviewedAt ? dayjs(detail.qualification.reviewedAt).format("YYYY-MM-DD HH:mm:ss") : "尚未人工审核" },
            { key: "reason", label: "审核依据", span: 2, children: detail.qualification.version ? detail.qualification.reason : "尚未填写" },
            { key: "attribution", label: "来源核验", children: labels[detail.attribution.status] || detail.attribution.status },
            { key: "evidence", label: "来源核验依据", children: detail.attribution.evidence || "尚未填写" },
          ]} />
          <details className="my-4"><summary className="cursor-pointer">查看客户提交原文</summary>
            <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-3 text-sm">{detail.lead.remark || "未提供原文"}</pre>
          </details>
          <Form form={form} layout="vertical" disabled={!!pending || storageBlocked}>
            {assessment && <Button size="small" className="mb-3" onClick={() => form.setFieldsValue({outcome:assessment.outcome,reason:assessment.reason})}>采用 AI 判断和依据</Button>}
            <Form.Item name="outcome" label="本次人工判断" rules={[{ required: true, message: "请选择你的判断" }]}>
              <Select placeholder="核对需求后选择" options={[
                { value: "pending", label: "待补资料" }, { value: "qualified", label: "有效询盘" }, { value: "disqualified", label: "无效询盘" },
              ]} />
            </Form.Item>
            <Form.Item name="reason" label="判断依据" rules={[{ required: true, whitespace: true, min: 3, max: 1000, transform: (value: unknown) => typeof value === "string" ? value.trim() : value, message: "请填写3至1000字的判断依据" }]}>
              <Input.TextArea rows={3} maxLength={1000} placeholder="例如需求、采购项目与产品适配依据，或还需补充的资料" />
            </Form.Item>
            <Form.Item name="followupNote" label="本次跟进记录（可选）">
              <Input.TextArea rows={2} maxLength={500} placeholder="记录实际联系情况及下一步" />
            </Form.Item>
            <Form.Item name="attributionStatus" label="来源核验（可选）">
              <Select allowClear placeholder="保留已有核验状态" options={[
                { value: "verified", label: "已核验来源" }, { value: "unverified", label: "尚未核验" }, { value: "conflict", label: "来源证据冲突" },
              ]} />
            </Form.Item>
            {attributionStatus && <Form.Item name="attributionEvidence" label="来源核验依据" rules={[{ required: true, whitespace: true, min: 3, max: 1000, transform: (value: unknown) => typeof value === "string" ? value.trim() : value, message: "请填写3至1000字的来源依据" }]}>
              <Input.TextArea rows={2} maxLength={1000} placeholder="填写实际核对过的表单收据或来源证据" />
            </Form.Item>}
          </Form>
        </>}
      </Spin>
    </Modal>
  </>;
}
