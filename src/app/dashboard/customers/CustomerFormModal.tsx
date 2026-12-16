"use client";

import { ChoiceField } from "./ChoiceField";
import { useRef, useState } from "react";
import { App, Button, Modal, Form, Input, Select, DatePicker } from "antd";
import {
  CUSTOMER_LEVEL_OPTIONS,
  CUSTOMER_CATEGORY_OPTIONS,
  SOURCE_CHANNEL_OPTIONS,
} from "@/lib/constants";
import dayjs from "dayjs";
import { useRouter } from "next/navigation";
import { customerWorkflow, dealStatuses, followupStatuses, recordedDeal, storedDeal, type DealStatus, type DossierWorkflow } from "@/lib/customers/service";
import type { ContactDates } from "@/lib/customers/service";

const contactFields = [
  { name: "contactName", label: "联系人", placeholder: "请输入联系人姓名" },
  { name: "email", label: "邮箱", placeholder: "请输入邮箱" },
  { name: "phone", label: "手机", placeholder: "请输入手机号" },
  { name: "whatsapp", label: "WhatsApp", placeholder: "请输入 WhatsApp 号码" },
  { name: "website", label: "网址/域名", placeholder: "请输入客户网址或域名" },
  { name: "country", label: "国家", placeholder: "请输入国家" },
  { name: "city", label: "城市", placeholder: "请输入城市" },
];

interface CustomerFormValue {
  id: string;
  customerName: string;
  companyName: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  whatsapp?: string | null;
  website?: string | null;
  country: string | null;
  city?: string | null;
  sourceChannel: string | null;
  customerSource?: string | null;
  interestedProduct?: string | null;
  status: string;
  workflow?: DossierWorkflow;
  contactState?: ContactDates;
  followupStatus?: string | null;
  nextAction?: string | null;
  level?: string | null;
  category?: string | null;
  nextFollowupAt: string | null;
  remark?: string | null;
  ownerId?: string | null;
  collaborators?: Array<{
    id: string;
    username: string;
    nickname: string | null;
  }>;
  collaboratorIds?: string[];
}

export interface TeamOptions {
  currentUser: {
    userId: string;
    isCompanyManager: boolean;
  };
  users: Array<{
    id: string;
    username: string;
    nickname: string | null;
    departmentId: string | null;
    canOwn: boolean;
  }>;
  departments: Array<{
    id: string;
    name: string;
  }>;
}

interface CustomerFormModalProps {
  open: boolean;
  customer: CustomerFormValue | null;
  teamOptions?: TeamOptions | null;
  onClose: () => void;
  draft?: { customerName: string; email: string };
  onSuccess: (id: string) => void;
}

export default function CustomerFormModal({
  open,
  customer,
  draft,
  teamOptions,
  onClose,
  onSuccess,
}: CustomerFormModalProps) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const submitting = useRef(false);
  const changed = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const isEdit = !!customer;
  const suggestedDeal = customer ? (customer.workflow ?? customerWorkflow(customer, customer.contactState, true)).deal : "进行中";

  const initialValues = customer ? {
    ...customer,
    deal: recordedDeal(customer.status),
    followupStatus: customer.followupStatus || undefined,
    collaboratorIds: customer.collaboratorIds ?? customer.collaborators?.map(item => item.id) ?? [],
    nextFollowupAt: customer.nextFollowupAt ? dayjs(customer.nextFollowupAt) : undefined,
  } : {
    ...draft,
    ownerId: teamOptions?.currentUser.isCompanyManager ? teamOptions.currentUser.userId : undefined,
  };

  const handleOk = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      const fields = await form.validateFields();
      const values = isEdit
        ? Object.fromEntries([...changed.current].map(key => [key, fields[key] ?? null]))
        : {...fields};
      if (isEdit && !Object.keys(values).length) {
        onClose();
        return;
      }
      if (isEdit && values.ownerId && customer?.ownerId) values.expectedOwnerId=customer.ownerId;
      if (values.deal) {
        values.status = storedDeal[values.deal as DealStatus];
        delete values.deal;
      }
      if (values.nextFollowupAt) values.nextFollowupAt = values.nextFollowupAt.toISOString();

      const url = isEdit
        ? `/api/customers/${customer?.id}`
        : "/api/customers";
      const method = isEdit ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = await res.json();
      if (data.code === 0) {
        message.success(isEdit ? "更新成功" : "创建成功");
        onSuccess(customer?.id ?? data.data.id);
      } else {
        message.error(data.message);
      }
    } catch (err) {
      if (!(err && typeof err === "object" && "errorFields" in err)) message.error("保存结果未确认，请刷新客户档案核对。");
    } finally {
      submitting.current = false; setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? "编辑客户" : "新增客户"}
      open={open}
      onOk={handleOk}
      confirmLoading={busy}
      onCancel={() => { if (!busy) onClose(); }}
      width={640}
      centered
      styles={{body:{maxHeight:"min(70dvh, 720px)",overflowY:"auto",paddingInline:2}}}
      afterClose={() => changed.current.clear()}
      destroyOnHidden
    >
      <Form form={form} initialValues={initialValues} clearOnDestroy layout="vertical" className="mt-4"
        onValuesChange={delta => Object.keys(delta).forEach(key => changed.current.add(key))}>
        <div className="grid grid-cols-2 gap-x-4">
          <Form.Item
            name="customerName"
            label="客户名称"
            rules={[{ required: true, message: "请输入客户名称" }]}
          >
            <Input placeholder="请输入客户名称" />
          </Form.Item>
          <Form.Item name="companyName" label="公司名称">
            <Input placeholder="请输入公司名称" />
          </Form.Item>
          <Form.Item name="deal" label="档案成交态">
            <Select placeholder={"自动判断 · " + suggestedDeal} options={dealStatuses.map(value => ({label: value, value}))} />
          </Form.Item>
          <Form.Item name="followupStatus" label="跟进状态">
            <Select allowClear placeholder={customer?.workflow?.followup ?? "按负责人和往来判断"}
              options={followupStatuses.map(value => ({label: value, value}))} />
          </Form.Item>
          <Form.Item name="nextAction" label="下一步" className="col-span-2">
            <Input maxLength={255} placeholder="例如：周三确认客户所需的规格" />
          </Form.Item>
          {contactFields.map(({ name, label, placeholder }) => (
            <Form.Item key={name} name={name} label={label}>
              <Input placeholder={placeholder} />
            </Form.Item>
          ))}
          <ChoiceField name="sourceChannel" label="来源渠道" choices={SOURCE_CHANNEL_OPTIONS} />
          <ChoiceField name="customerSource" label="客户来源" choices={SOURCE_CHANNEL_OPTIONS} />
          <Form.Item name="interestedProduct" label="感兴趣产品">
            <Input placeholder="请输入感兴趣产品" />
          </Form.Item>
          <ChoiceField name="level" label="客户等级" choices={CUSTOMER_LEVEL_OPTIONS} />
          <ChoiceField name="category" label="客户归类" choices={CUSTOMER_CATEGORY_OPTIONS} />
          <Form.Item name="nextFollowupAt" label="下次跟进时间" className="col-span-2">
            <DatePicker showTime className="w-full" />
          </Form.Item>
          <Form.Item name="remark" label="备注" className="col-span-2">
            <Input.TextArea rows={3} placeholder="请输入备注" />
          </Form.Item>
          {teamOptions?.currentUser.isCompanyManager && (
            <>
              <Form.Item name="ownerId" label="所属业务员">
                <select className="w-full rounded-md border border-gray-300 bg-white px-2 py-1.5">
                  <option value="">选择客户所属业务员</option>
                  {teamOptions.users.filter(item=>item.canOwn || item.id===customer?.ownerId).map(item=>
                    <option key={item.id} value={item.id} disabled={!item.canOwn}>{item.nickname || item.username}</option>
                  )}
                </select>
              </Form.Item>
              <Form.Item name="collaboratorIds" label="协作人">
                <Select
                  mode="multiple"
                  placeholder="选择协作人"
                  allowClear
                  options={teamOptions.users.map((item) => ({
                    label: item.nickname || item.username,
                    value: item.id,
                  }))}
                />
              </Form.Item>
            </>
          )}
        </div>
      </Form>
    </Modal>
  );
}

export function NewCustomerButton() {
  const router = useRouter();
  const { message } = App.useApp();
  const [team, setTeam] = useState<TeamOptions | null>(null);
  const [loading, setLoading] = useState(false);
  async function open() {
    setLoading(true);
    try {
      const response = await fetch("/api/team/options", {cache:"no-store"});
      const result = await response.json();
      if (!response.ok || result.code !== 0) throw Error();
      setTeam(result.data);
    } catch { message.error("读取负责人失败，请重试"); }
    finally { setLoading(false); }
  }
  return <><Button type="primary" onClick={open} loading={loading}>新增客户</Button>
    {team && <CustomerFormModal open customer={null} teamOptions={team} onClose={()=>setTeam(null)}
      onSuccess={id=>{setTeam(null);router.push("/dashboard/customers/"+id);router.refresh();}}/>}</>;
}
