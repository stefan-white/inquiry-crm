"use client";

import { Suspense, useEffect, useEffectEvent, useLayoutEffect, useOptimistic, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { App, Modal, Avatar, Drawer, Dropdown, Grid, Layout } from "antd";
import {
  AppstoreOutlined, SearchOutlined, DownOutlined, RightOutlined, SendOutlined, SwapOutlined, GlobalOutlined, FileSearchOutlined, PartitionOutlined, AuditOutlined, UserSwitchOutlined,
  DashboardOutlined,
  InboxOutlined,
  LogoutOutlined,
  MailOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import frame from "./frame.module.css";
import { LOCAL_UPGRADE_VERSION } from "@/lib/constants";

const { Header, Sider, Content } = Layout;
const { useBreakpoint } = Grid;

const menuItems = [
  { key: "/dashboard/operations", label: "运营工作台", icon: <DashboardOutlined />, href: "/dashboard/operations", managerOnly: true },
  { key: "/dashboard", label: "我的工作台", icon: <DashboardOutlined />, href: "/dashboard", salesOnly: true },
  { key: "/dashboard/inquiries", label: "每日询盘", icon: <InboxOutlined />, href: "/dashboard" },
  { key: "/dashboard/followups", label: "跟进看板", icon: <AppstoreOutlined />, href: "/dashboard/followups" },
  { key: "/dashboard/customers", label: "客户档案", icon: <TeamOutlined />, href: "/dashboard/customers?view=board" },
  { key: "/dashboard/followups/first-contact", label: "首联任务", icon: <SendOutlined />, href: "/dashboard/followups/first-contact" },
  { key: "/dashboard/followups/handoffs", label: "客户交接", icon: <SwapOutlined />, href: "/dashboard/followups/handoffs" },
  { key: "/dashboard/leads", label: "网站询盘", icon: <GlobalOutlined />, href: "/dashboard/leads", managerOnly: true },
  { key: "/dashboard/operations/mail-analysis", label: "邮件分析", icon: <FileSearchOutlined />, href: "/dashboard/operations/mail-analysis", managerOnly: true },
  { key: "/dashboard/operations/mail-forwards", label: "转发记录", icon: <PartitionOutlined />, href: "/dashboard/operations/mail-forwards", managerOnly: true },
  { key: "/dashboard/operations/customer-ownership", label: "客户归属", icon: <AuditOutlined />, href: "/dashboard/operations/customer-ownership", managerOnly: true },
  { key: "/dashboard/operations/sales-departures", label: "离职交接", icon: <UserSwitchOutlined />, href: "/dashboard/operations/sales-departures", managerOnly: true },
  { key: "/dashboard/mail/settings", label: "邮箱设置", icon: <MailOutlined />, href: "/dashboard/mail/settings" },
];

interface UserInfo {
  username: string;
  teamRole: string;
}

function InquirySelection({ onChange }: { onChange: (selected: boolean) => void }) {
  const searchParams = useSearchParams();
  const view = searchParams.get("view");
  const selected = view === "inquiries" || (view !== "workbench" && view !== "mail" && view !== "forwards"
    && ["date", "year", "channel", "page", "mode"].some(key => searchParams.has(key)));
  useLayoutEffect(() => onChange(selected), [onChange, selected]);
  return null;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { message } = App.useApp();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [salesInquiry, setSalesInquiry] = useState(false);
  const screens = useBreakpoint();
  const isMobile = !screens.lg;

  const fetchUser = useEffectEvent(async () => {
    try {
      const response = await fetch("/api/auth/session");
      const body = await response.json();
      if (body.code === 0) setUser(body.data);
      else router.replace("/login");
    } catch {
      router.replace("/login");
    }
  });

  useEffect(() => {
    void fetchUser();
  }, []);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    message.success("已退出登录");
    router.replace("/login");
  }

  const [jump, setJump] = useState(false);
  const [term, setTerm] = useState("");
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setTerm("");
        setJump(open => !open);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const manager = user?.teamRole === "admin" || user?.teamRole === "owner";
  const available = menuItems.filter(item => (!("managerOnly" in item) || manager) &&
    (!("salesOnly" in item) || user?.teamRole === "sales"));
  const destination = (item: typeof menuItems[number]) => item.key === "/dashboard/inquiries" && user?.teamRole === "sales" ? "/dashboard?view=inquiries" : item.href;
  const results = available.filter(item => item.label.includes(term.trim()));
  const sub = available.filter(({key}) => key !== "/dashboard" && (pathname === key || pathname.startsWith(key + "/")))
    .sort((a, b) => b.key.length - a.key.length)[0];
  const selectedKey = sub?.key ?? (pathname.startsWith("/dashboard/mail") ? "/dashboard/mail/settings"
    : user?.teamRole === "sales" && !salesInquiry ? "/dashboard" : "/dashboard/inquiries");
  const [pending, startNavigation] = useTransition();
  const [activeKey, selectDestination] = useOptimistic(selectedKey);
  const navigationLabel = (item: typeof menuItems[number]) => item.label;
  const activeItem = menuItems.find(item => item.key === activeKey);
  const currentLabel = !pending && pathname.startsWith("/dashboard/mail/") && !pathname.startsWith("/dashboard/mail/settings")
    ? "邮件原件与归档" : activeItem && navigationLabel(activeItem);

  const navigation = (
    <div className={frame.navWrap}>
      <nav aria-label="主导航" className={frame.menu}>
        {available.map(item => {
          const href = destination(item);
          const group = item.key === "/dashboard/leads" ? "运营管理" : item.key === "/dashboard/mail/settings" ? "系统" : item === available[0] ? "工作空间" : "";
          return <div key={item.key}>
            {group && <div className={frame.group}>{(isMobile || !collapsed) && group}</div>}
            <Link prefetch={false} href={href} aria-label={navigationLabel(item)}
            aria-current={selectedKey === item.key ? "page" : undefined}
            data-selected={activeKey === item.key}
            title={!isMobile && collapsed ? navigationLabel(item) : undefined}
            onNavigate={event => {
              event.preventDefault();
              setMobileNavOpen(false);
              startNavigation(() => {
                selectDestination(item.key);
                router.push(href);
              });
            }}>
            {item.icon}
            {(isMobile || !collapsed) && <span>{navigationLabel(item)}</span>}
          </Link></div>;
        })}
      </nav>
      <div className={frame.version}>
        <svg viewBox="0 0 210 118" aria-hidden="true" fill="none">
          {Array.from({length: 12}, (_, i) => <path key={i} d={`M-12 ${40+i*6} L45 ${8+i*6} l65 36 60 -33 60 33`} stroke="currentColor" />)}
          <path d="M45 8v66m65-30v66m60-99v66" stroke="currentColor"/>
          <path d="M110 44l60-33" stroke="#EE9000" strokeWidth="2"/>
          <circle cx="110" cy="44" r="3" fill="#EE9000" />
        </svg>
        {(isMobile || !collapsed) && <span>Inquiry CRM <small>{LOCAL_UPGRADE_VERSION.replace("Local ", "")}</small></span>}
      </div>
    </div>
  );

  return (
    <Layout className={frame.shell}>
      <Suspense><InquirySelection onChange={setSalesInquiry} /></Suspense>
      <a className={frame.skip} href="#sales-content">跳到主要内容</a>
      {!isMobile && (
        <Sider
          trigger={null}
          collapsible
          collapsed={collapsed}
          collapsedWidth={80}
          theme="light"
          className={frame.sidebar}
          width={208}
          style={{ position: "sticky", top: 0, height: "100dvh" }}
        >
          <div className={frame.logo}>
            <Link href="/dashboard" className={frame.wordmark}>
              {collapsed ? "IC" : <Image src="/brand/logo.svg" alt="Inquiry CRM" width={115} height={38} priority />}
            </Link>
          </div>
          {navigation}
        </Sider>
      )}
      <Layout className="bg-transparent" style={{ minHeight: "100dvh", background: "var(--crm-page)" }}>
        <Header className={frame.top}>
          <div className={frame.crumb}>
            <button
              type="button"
              aria-label={isMobile ? "打开导航" : collapsed ? "展开导航" : "收起导航"}
              onClick={() => isMobile ? setMobileNavOpen(true) : setCollapsed(!collapsed)}
            >
              {isMobile || collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            </button>
            <span>Inquiry CRM</span><i>/</i><b>{currentLabel}</b>
          </div>
          <div className={frame.tools}>
          <button type="button" className={frame.jump} aria-label="快速跳转" onClick={() => { setTerm(""); setJump(true); }}>
            <SearchOutlined /><span>快速跳转</span><kbd>⌘ K</kbd>
          </button>
          <Modal title="快速跳转" open={jump} onCancel={() => setJump(false)} footer={null} destroyOnHidden
            afterOpenChange={open => { if (open) document.getElementById("crm-jump")?.focus(); }}>
            <input className={frame.find} id="crm-jump" aria-label="搜索功能" placeholder="搜索功能名称" value={term}
              onChange={e=>setTerm(e.target.value)} onKeyDown={e=>{
                if(e.key === "Enter" && !e.nativeEvent.isComposing && results.length) { setJump(false); router.push(destination(results[0])); }
              }} />
            <div className={frame.results}>{results.map(item=><Link key={item.key} prefetch={false} href={destination(item)} onClick={()=>setJump(false)}>
              {item.icon} {item.label} <RightOutlined /></Link>)}
              {!results.length && <p>未找到匹配的功能</p>}
            </div>
          </Modal>
          <Dropdown menu={{ items: [{ key: "logout", icon: <LogoutOutlined />, label: "退出登录", onClick: logout }] }}>
            <button type="button" aria-label="账号菜单" className={frame.account}>
              <Avatar icon={<UserOutlined />} size={30} className={frame.avatar} />
              <span className="hidden text-sm font-medium text-[var(--crm-ink)] sm:inline">{user?.username || "加载中..."}</span>
              <DownOutlined style={{fontSize:10}}/>
            </button>
          </Dropdown></div>
        </Header>
        <Content id="sales-content" tabIndex={-1} className={frame.content} style={{ minHeight: "calc(100dvh - 120px)" }}>
          {pending && <p className={frame.loading} role="status">正在打开{currentLabel}…</p>}
          <div hidden={pending} aria-busy={pending}>{children}</div>
        </Content>
      </Layout>
      <Drawer
        title={<Link href="/dashboard" className={frame.wordmark} onClick={() => setMobileNavOpen(false)}><Image src="/brand/logo.svg" alt="Inquiry CRM" width={115} height={38} priority /></Link>}
        placement="left"
        open={isMobile && mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        size={272} className={frame.mobile}
      >
        {navigation}
      </Drawer>
    </Layout>
  );
}
