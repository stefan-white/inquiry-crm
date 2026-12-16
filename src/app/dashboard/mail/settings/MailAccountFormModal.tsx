"use client";

import { useEffect, useRef, useState } from "react";
import { App, Modal, Form, Input, InputNumber, Switch } from "antd";

interface MailAccount {
  id: string;
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
}

interface MailAccountFormModalProps {
  createEndpoint?: string;
  ownerName?: string;
  open: boolean;
  account: MailAccount | null;
  onClose: () => void;
  onSuccess: () => void;
}

export default function MailAccountFormModal({
  open,
  createEndpoint,
  ownerName,
  account,
  onClose,
  onSuccess,
}: MailAccountFormModalProps) {
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const isEdit = !!account;

  const domainOf = (address: unknown) =>
    typeof address === "string"
      ? /^[^@\s]+@([^@\s]+\.[^@\s.]{2,})$/
          .exec(address.trim())?.[1]
          ?.toLowerCase() || ""
      : "";
  const targetOwner = createEndpoint?.match(
    /^\/api\/admin\/users\/(\d+)\/mailboxes$/,
  )?.[1];
  const domain = domainOf(Form.useWatch("email", form));
  const [notice, setNotice] = useState("");
  const [looking, setLooking] = useState(false);
  const manual = useRef(false),
    lastDomain = useRef("");
  useEffect(() => {
    if (!open || isEdit || !domain) {
      setLooking(false);
      return;
    }
    if (manual.current) return;
    const ctrl = new AbortController();
    setLooking(true);
    setNotice("正在识别邮箱服务商…");
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          "/api/mail/imap-settings?domain=" +
            encodeURIComponent(domain) +
            (targetOwner ? "&owner=" + targetOwner : ""),
          { signal: ctrl.signal, cache: "no-store" },
        );
        const profile = res.ok ? (await res.json()).data : null;
        if (
          ctrl.signal.aborted ||
          manual.current ||
          domainOf(form.getFieldValue("email")) !== domain
        )
          return;
        if (profile) {
          form.setFieldsValue({
            imapHost: profile.imapHost,
            imapPort: profile.imapPort,
            imapSecure: profile.imapSecure,
          });
          setNotice(
            "已识别" + profile.provider + "，连接设置已填好，可以手动修改。",
          );
        } else {
          setNotice("未能识别邮箱服务商，请手动填写 IMAP 设置。");
        }
      } catch {
        if (!ctrl.signal.aborted && !manual.current)
          setNotice("暂时无法识别邮箱服务商，可手动填写。");
      } finally {
        if (!ctrl.signal.aborted) setLooking(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [domain, open, isEdit, form, targetOwner]);
  function onChange(changed: Record<string, unknown>) {
    if (isEdit) return;
    if ("email" in changed) {
      const next = domainOf(changed.email);
      if (next !== lastDomain.current) {
        const old = lastDomain.current;
        lastDomain.current = next;
        manual.current = false;
        setNotice("");
        form.setFieldsValue({
          imapHost: "",
          imapPort: 993,
          imapSecure: true,
          ...(old ? { password: undefined } : {}),
        });
      }
    } else if (
      ["imapHost", "imapPort", "imapSecure"].some((key) => key in changed)
    ) {
      manual.current = true;
      setLooking(false);
      setNotice("使用手动填写的连接设置。");
    }
  }
  const handleOk = async () => {
    if (saving || (looking && !manual.current)) return;
    try {
      const values = await form.validateFields();

      setSaving(true);
      const url = isEdit
        ? `/api/mail/accounts/${account.id}`
        : createEndpoint || "/api/mail/accounts";
      const method = isEdit ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...values,
          password: values.password || undefined,
        }),
      });
      const data = await res.json();
      if (data.code === 0) {
        message.success(data.data?.collectionPaused ? "邮箱已改绑，自动收集已暂停。请核对后重新开启。" : isEdit ? "更新成功" : "添加成功");
        onSuccess();
      } else {
        message.error(data.message);
      }
    } catch (error) {
      if (!(error && typeof error === "object" && "errorFields" in error))
        message.error("无法确认保存结果，请刷新邮箱列表后重试");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={
        isEdit
          ? "编辑邮箱"
          : ownerName
            ? "给" + ownerName + "添加邮箱"
            : "添加邮箱"
      }
      open={open}
      onOk={handleOk}
      confirmLoading={saving}
      onCancel={() => {
        if (!saving) onClose();
      }}
      okButtonProps={{ disabled: looking }}
      afterClose={() => {
        manual.current = false;
        lastDomain.current = "";
        setNotice("");
        setLooking(false);
      }}
      width={500}
      destroyOnHidden
    >
      <Form
        form={form}
        preserve={false}
        clearOnDestroy
        initialValues={
          account
            ? {
                email: account.email,
                imapHost: account.imapHost,
                imapPort: account.imapPort,
                imapSecure: account.imapSecure,
              }
            : { imapPort: 993, imapSecure: true }
        }
        onValuesChange={onChange}
        layout="vertical"
        className="mt-4"
      >
        <Form.Item
          name="email"
          label="邮箱地址"
          rules={[
            { required: true, message: "请输入邮箱地址" },
            { type: "email", message: "请输入正确的邮箱格式" },
          ]}
        >
          <Input placeholder="例如：your@example.com" disabled={isEdit} />
        </Form.Item>
        <Form.Item
          name="imapHost"
          label="IMAP 服务器"
          extra={
            !isEdit && (
              <span role="status">
                {notice || "输入业务邮箱地址后自动识别。"}
              </span>
            )
          }
          rules={[{ required: true, message: "请输入 IMAP 服务器地址" }]}
        >
          <Input placeholder="例如：imap.gmail.com" />
        </Form.Item>
        <div className="grid grid-cols-2 gap-x-4">
          <Form.Item
            name="imapPort"
            label="端口"
            rules={[{ required: true, message: "请输入端口" }]}
          >
            <InputNumber min={1} max={65535} className="w-full" />
          </Form.Item>
          <Form.Item name="imapSecure" label="SSL/TLS" valuePropName="checked">
            <Switch checkedChildren="开启" unCheckedChildren="关闭" />
          </Form.Item>
        </div>
        {!isEdit && (
          <Form.Item
            name="collect"
            label="自动收集询盘和客户邮件往来"
            valuePropName="checked"
            extra="开启后后台同步近期邮件；符合规则的新询盘分给邮箱所属业务员，匹配客户的来信和发信进入客户动态。"
          >
            <Switch />
          </Form.Item>
        )}
        <Form.Item
          name="password"
          label="密码/授权码"
          extra={
            isEdit
              ? "更改邮箱、服务器、端口或 SSL/TLS 时需要重新输入；连接设置不变可留空。"
              : undefined
          }
          dependencies={["email", "imapHost", "imapPort", "imapSecure"]}
          rules={[
            ({ getFieldValue }) => ({
              validator(_, value) {
                const required =
                  !account ||
                  (
                    ["email", "imapHost", "imapPort", "imapSecure"] as const
                  ).some((key) => getFieldValue(key) !== account[key]);
                return required && !value
                  ? Promise.reject(new Error("请输入邮箱密码或授权码"))
                  : Promise.resolve();
              },
            }),
          ]}
        >
          <Input.Password placeholder="请输入邮箱密码或授权码" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
