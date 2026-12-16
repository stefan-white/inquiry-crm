"use client";

import { ChoiceField } from "../ChoiceField";
import { App, Modal, Form, Input, DatePicker } from "antd";
import {
  FOLLOWUP_METHOD_OPTIONS,
  FOLLOWUP_RESULT_OPTIONS,
} from "@/lib/constants";
import dayjs from "dayjs";

interface FollowupFormModalProps {
  open: boolean;
  customerId: string;
  customerName?: string;
  followup?: Record<string, unknown> | null;
  onClose: () => void;
  onSuccess: () => void;
}

export default function FollowupFormModal({
  open,
  customerId,
  customerName,
  followup,
  onClose,
  onSuccess,
}: FollowupFormModalProps) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const isEdit = !!followup;

  const initFormValues = () => {
    if (followup) {
      form.setFieldsValue({
        ...followup,
        followupAt: followup.followupAt
          ? dayjs(followup.followupAt as string)
          : undefined,
        nextFollowupAt: followup.nextFollowupAt
          ? dayjs(followup.nextFollowupAt as string)
          : undefined,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        followupAt: dayjs(),
      });
    }
  };

  const handleOk = async () => {
    try {
      const values = await form.validateFields();
      values.customerId = customerId;
      if (values.followupAt) {
        values.followupAt = values.followupAt.toISOString();
      }
      if (values.nextFollowupAt) {
        values.nextFollowupAt = values.nextFollowupAt.toISOString();
      }

      const url = isEdit
        ? `/api/followups/${(followup as Record<string, unknown>).id}`
        : "/api/followups";
      const method = isEdit ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = await res.json();
      if (data.code === 0) {
        message.success(isEdit ? "更新成功" : "添加成功");
        onSuccess();
      } else {
        message.error(data.message);
      }
    } catch {
      // validation failed
    }
  };

  return (
    <Modal
      title={
        isEdit
          ? "编辑跟进记录"
          : `添加跟进${customerName ? ` - ${customerName}` : ""}`
      }
      open={open}
      onOk={handleOk}
      onCancel={onClose}
      width={600}
      afterOpenChange={(visible) => { if (visible) initFormValues(); }}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" className="mt-4">
        <div className="grid grid-cols-2 gap-x-4">
          <Form.Item
            name="followupAt"
            label="跟进时间"
            rules={[{ required: true, message: "请选择跟进时间" }]}
          >
            <DatePicker showTime className="w-full" />
          </Form.Item>
          <ChoiceField name="followupMethod" label="跟进方式" choices={FOLLOWUP_METHOD_OPTIONS} />
          <Form.Item name="content" label="跟进内容" className="col-span-2">
            <Input.TextArea rows={3} placeholder="请输入跟进内容" />
          </Form.Item>
          <Form.Item
            name="customerFeedback"
            label="客户反馈"
            className="col-span-2"
          >
            <Input.TextArea rows={2} placeholder="请输入客户反馈" />
          </Form.Item>
          <ChoiceField name="followupResult" label="跟进结果" choices={FOLLOWUP_RESULT_OPTIONS} />
          <Form.Item name="nextFollowupAt" label="下次跟进时间">
            <DatePicker showTime className="w-full" />
          </Form.Item>
          <Form.Item name="remark" label="备注" className="col-span-2">
            <Input.TextArea rows={2} placeholder="请输入备注" />
          </Form.Item>
        </div>
      </Form>
    </Modal>
  );
}
