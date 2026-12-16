"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Alert, Button, Card, Input, Space, Table, Tag, Typography } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import type { WebsiteAssessment } from "@/lib/website-ai";
import WebsiteLeadCustomer from "@/components/WebsiteLeadCustomer";
import WebsiteLeadReview from "@/components/WebsiteLeadReview";

const { Text } = Typography;

type WebsiteLead = {
  taskId: string | null;
  canAssess: boolean;
  aiStatus: string | null;
  assessment: WebsiteAssessment | null;
  id: string;
  leadNo: string;
  title: string;
  companyName: string | null;
  contactName: string | null;
  email: string | null;
  country: string | null;
  interestedProduct: string | null;
  status: string;
  customerId: string | null;
  createdAt: string;
  receiver: { id: string; name: string } | null;
};

type LeadPage = {
  list: WebsiteLead[];
  total: number;
  page: number;
  pageSize: number;
};

function WebsiteAssessmentView({lead,onSaved}:{lead:WebsiteLead;onSaved:()=>void}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  async function assess() {
    setBusy(true); setError("");
    try {
      const res = await fetch(`/api/website-leads/${lead.id}/assessment`, {method:"POST"});
      const value = await res.json();
      if (!res.ok) throw new Error(value.error === "assessment_in_progress" ? "正在审核，请稍后刷新查看。" : "AI 审核暂未完成，可稍后重试。");
      onSaved();
    } catch (err) { setError(err instanceof Error ? err.message : "读取失败"); }
    finally { setBusy(false); }
  }
  const a = lead.assessment;
  if (a) return <details><summary className="cursor-pointer">AI 审核 · {{qualified:"有效询盘",pending:"待补资料",disqualified:"无效询盘"}[a.outcome]}</summary>
    <p>需求：{a.summary}</p><p>依据：{a.reason}</p><p>建议跟进：{a.nextStep}</p></details>;
  return <div><Button size="small" loading={busy} onClick={assess}>{lead.aiStatus === "failed" ? "重试 AI 审核" : "AI 审核整理"}</Button>
    {error && <p role="status">{error}</p>}</div>;
}

export default function WebsiteLeadsPage() {
  return <Suspense fallback={<p role="status">正在读取网站询盘…</p>}><WebsiteLeads /></Suspense>;
}

function WebsiteLeads() {
  const focused = useSearchParams().get("websiteLeadId");
  const [data, setData] = useState<LeadPage>({ list: [], total: 0, page: 1, pageSize: 20 });
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "20" });
      if (focused) params.set("websiteLeadId", focused);
      if (query) params.set("keyword", query);
      const response = await fetch(`/api/website-leads?${params}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || body.code !== 0) throw new Error("read_failed");
      setData(body.data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [page, query, focused]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-label="网站询盘">
      <div className="mb-5">
        <h1 className="mb-1">网站询盘</h1>
        <Text type="secondary">审核网站提交的询盘，关联已有客户或新建档案。</Text>
      </div>
      {focused && <p className="mb-3"><Link href="/dashboard/leads">查看全部网站登记</Link></p>}

      <Card className="mb-4">
        <Space.Compact className="w-full max-w-xl">
          <Input
            value={keyword}
            allowClear
            placeholder="搜索编号、公司、联系人或邮箱"
            onChange={(event) => setKeyword(event.target.value)}
            onPressEnter={() => { setPage(1); setQuery(keyword.trim()); }}
          />
          <Button
            type="primary"
            icon={<SearchOutlined />}
            onClick={() => { setPage(1); setQuery(keyword.trim()); }}
          >
            查询
          </Button>
        </Space.Compact>
      </Card>

      {failed && (
        <Alert
          className="mb-4"
          type="warning"
          showIcon
          title="网站询盘读取失败"
          description="没有使用占位数据。请核对登录状态或稍后重试。"
          action={<Button onClick={() => void load()}>重试</Button>}
        />
      )}

      <Card>
        <Table<WebsiteLead>
          rowKey="id"
          loading={loading}
          dataSource={data.list}
          pagination={{
            current: data.page,
            pageSize: data.pageSize,
            total: data.total,
            showSizeChanger: false,
            onChange: setPage,
          }}
          columns={[
            {
              title: "询盘",
              key: "lead",
              render: (_, lead) => (
                <Space direction="vertical" size={3}>
                  <Text strong>{lead.title}</Text>
                  {lead.canAssess && <WebsiteAssessmentView lead={lead} onSaved={() => void load()} />}
                  <Text type="secondary">#{lead.id} · {lead.leadNo} · {new Date(lead.createdAt).toLocaleString("zh-CN")}</Text>
                </Space>
              ),
            },
            {
              title: "客户资料",
              key: "contact",
              render: (_, lead) => (
                <Space direction="vertical" size={0}>
                  <Text>{lead.companyName || "公司待核对"}</Text>
                  <Text type="secondary">{[lead.contactName, lead.email, lead.country].filter(Boolean).join(" · ") || "联系人待核对"}</Text>
                </Space>
              ),
            },
            {
              title: "状态",
              key: "status",
              render: (_, lead) => lead.customerId
                ? <Link href={`/dashboard/customers/${lead.customerId}`}>已关联客户 #{lead.customerId}</Link>
                : <Tag className={lead.status === "open" ? "!text-[#804a00] !bg-[#fff4e2] !border-[#ffcf81]" : ""}>{lead.status === "open" ? "待处理" : lead.status}</Tag>,
            },
            {
              title: "操作",
              key: "actions",
              render: (_, lead) => (
                <Space wrap>
                  <WebsiteLeadReview assessment={lead.assessment} leadId={lead.id} onSaved={() => void load()} />
                  {lead.taskId && <Link href={"/dashboard/followups/first-contact?task=" + lead.taskId}>查看询盘交接</Link>}
                  <WebsiteLeadCustomer leadId={lead.id} onSaved={() => void load()} />
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </section>
  );
}
