"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import BrandMark from "@/components/BrandMark";
import { App, Button, Card, Form, Input, Segmented, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";

type LoginMode = "user" | "admin";

interface UnifiedLoginPageProps {
  wecomEnabled?: boolean;
  defaultMode?: LoginMode;
  workspacePath?: string;
}

const LOGIN_CONFIG: Record<
  LoginMode,
  {
    title: string;
    endpoint: string;
    redirectTo: string;
    usernameLabel: string;
    usernamePlaceholder: string;
  }
> = {
  user: {
    title: "业务员登录",
    endpoint: "/api/auth/login",
    redirectTo: "/dashboard",
    usernameLabel: "用户名或邮箱",
    usernamePlaceholder: "请输入用户名或邮箱",
  },
  admin: {
    title: "管理员登录",
    endpoint: "/api/admin/auth/login",
    redirectTo: "/console/users",
    usernameLabel: "管理员账号",
    usernamePlaceholder: "请输入管理员账号",
  },
};

export default function UnifiedLoginPage({
  wecomEnabled = false,
  defaultMode = "user",
  workspacePath = "/dashboard",
}: UnifiedLoginPageProps) {
  const router = useRouter();
  const [form] = Form.useForm<{ username: string; password: string }>();
  const { message } = App.useApp();
  const [mode, setMode] = useState<LoginMode>(defaultMode);
  const [loading, setLoading] = useState(false);

  const current = LOGIN_CONFIG[mode];

  const onFinish = async (values: { username: string; password: string }) => {
    setLoading(true);
    try {
      const res = await fetch(current.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = await res.json();
      if (data.code === 0) {
        message.success("登录成功");
        router.push(mode === "user" ? workspacePath : current.redirectTo);
        return;
      }

      message.error(data.message || "登录失败，请稍后再试");
    } catch {
      message.error("网络错误，请稍后再试");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="crm-shell grid min-h-dvh place-items-center px-4 py-10">
      <Card className="w-full max-w-md">
        <BrandMark compact subtitle="Inquiry CRM" />
        <Typography.Title level={2} className="!my-6">{current.title}</Typography.Title>
        <Segmented block value={mode} aria-label="登录身份" options={[{ label:"业务员", value:"user" },{ label:"管理员", value:"admin" }]}
          onChange={value=>{setMode(value as LoginMode);form.setFieldValue("password","");}}/>
        {wecomEnabled && mode === "user" && <Button block className="my-4" href="/api/auth/wecom">企业微信扫码登录</Button>}
                <Form
                  form={form}
                  layout="vertical"
                  onFinish={onFinish}
                  size="large"
                  autoComplete="on"
                  className="[&_.ant-form-item]:!mb-4 sm:[&_.ant-form-item]:!mb-5"
                >
                  <Form.Item
                    name="username"
                    label={current.usernameLabel}
                    rules={[{ required: true, message: current.usernamePlaceholder }]}
                  >
                    <Input
                      autoComplete="username"
                      prefix={<UserOutlined />}
                      placeholder={current.usernamePlaceholder}
                      className="!rounded-xl !border-[var(--crm-line)] !py-2"
                    />
                  </Form.Item>
                  <Form.Item
                    name="password"
                    label="密码"
                    rules={[{ required: true, message: "请输入密码" }]}
                  >
                    <Input.Password
                      autoComplete="current-password"
                      prefix={<LockOutlined />}
                      placeholder="请输入密码"
                      className="!rounded-xl !border-[var(--crm-line)] !py-2"
                    />
                  </Form.Item>
                  <Form.Item className="!mb-3">
                    <Button
                      type="primary"
                      htmlType="submit"
                      loading={loading}
                      block
                      className="!h-12 !rounded-xl !border-0 !bg-[var(--crm-brand)] !font-semibold"
                    >
                      登录
                    </Button>
                  </Form.Item>
                </Form>
      </Card>
    </div>
  );
}
