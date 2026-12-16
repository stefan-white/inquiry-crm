"use client";

import { useState, useEffect, useEffectEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import frame from "@/app/dashboard/frame.module.css";
import BrandMark from "@/components/BrandMark";
import { App, Layout, Menu, Dropdown, Avatar, Drawer, Grid } from "antd";
import {
  TeamOutlined,
  LogoutOutlined,
  UserOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
} from "@ant-design/icons";

const { Header, Sider, Content } = Layout;
const { useBreakpoint } = Grid;

const menuItems = [
  {
    key: "/console/users",
    icon: <TeamOutlined />,
    label: <Link href="/console/users">用户与团队</Link>,
  },
];

interface AdminInfo {
  userId: string;
  username: string;
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { message } = App.useApp();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [admin, setAdmin] = useState<AdminInfo | null>(null);
  const screens = useBreakpoint();
  const isMobile = !screens.lg;

  const fetchAdmin = useEffectEvent(async () => {
    try {
      const res = await fetch("/api/admin/auth/session");
      const data = await res.json();
      if (data.code === 0) {
        setAdmin(data.data);
      } else {
        router.replace("/console/login");
      }
    } catch {
      router.replace("/console/login");
    }
  });

  useEffect(() => {
    fetchAdmin();
  }, []);

  const handleLogout = async () => {
    await fetch("/api/admin/auth/logout", { method: "POST" });
    message.success("已退出登录");
    router.replace("/console/login");
  };

  const handleMenuClick = () => {
    if (isMobile) {
      setMobileNavOpen(false);
    }
  };

  const selectedKey = "/console/users";

  return (
    <Layout className={frame.shell}>
      {!isMobile ? (
        <Sider
          trigger={null}
          collapsible
          collapsed={collapsed}
          collapsedWidth={80}
          theme="light"
          className={frame.sidebar} style={{position:"sticky",top:0,height:"100dvh"}}
          width={198}
        >
          <div className={frame.logo}>
            {collapsed ? (
              <span className="text-xl font-bold tracking-[0.12em] text-[var(--crm-brand)]">控制</span>
            ) : (
              <div className={frame.wordmark}><BrandMark compact subtitle="管理控制台" /></div>
            )}
          </div>
          <Menu
            theme="light"
            mode="inline"
            selectedKeys={[selectedKey]}
            items={menuItems}
            className={frame.menu}
          />
        </Sider>
      ) : null}
      <Layout style={{background:"var(--crm-page)"}}>
        <Header className={frame.top}>
          <div className={frame.crumb}><button type="button" aria-label="切换管理导航"
            onClick={() => {
              if (isMobile) {
                setMobileNavOpen(true);
                return;
              }
              setCollapsed(!collapsed);
            }}
          >
            {isMobile || collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          </button><span>Inquiry CRM</span><i>/</i><b>管理控制台</b></div>
          <Dropdown
            menu={{
              items: [
                {
                  key: "logout",
                  icon: <LogoutOutlined />,
                  label: "退出登录",
                  onClick: handleLogout,
                },
              ],
            }}
          >
            <div className="flex cursor-pointer items-center gap-2 rounded-full border border-[var(--crm-line)] bg-white px-2.5 py-1.5 shadow-sm">
              <Avatar
                icon={<UserOutlined />}
                size="small"
                className="!bg-[var(--crm-brand)]"
              />
              <span className="hidden text-sm font-medium text-[var(--crm-ink)] sm:inline">
                {admin?.username || "加载中..."}
              </span>
            </div>
          </Dropdown>
        </Header>
        <Content className={frame.content}>{children}</Content>
      </Layout>
      <Drawer
        title={<div className={frame.wordmark}><BrandMark compact subtitle="管理控制台" /></div>}
        placement="left"
        open={isMobile && mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        size={272}
        styles={{
          header: {
            borderBottom: "1px solid var(--crm-line)",
            padding: "16px 20px",
          },
          body: {
            padding: "12px 0",
            background: "#fff",
          },
        }}
      >
        <Menu
          theme="light"
          mode="inline"
          selectedKeys={[selectedKey]}
          items={menuItems}
          className={frame.menu}
          onClick={handleMenuClick}
        />
      </Drawer>
    </Layout>
  );
}
