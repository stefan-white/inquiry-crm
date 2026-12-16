import type { Metadata } from "next";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import CrmThemeProvider from "@/components/CrmThemeProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Inquiry CRM",
    template: "%s | Inquiry CRM",
  },
  description: "询盘与销售跟进系统，供管理员与业务员统一登录使用。",
  icons: { icon: "/brand/icon.svg" },
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
      "max-image-preview": "none",
      "max-snippet": -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[var(--crm-page)] text-[var(--crm-ink)]">
        <AntdRegistry>
          <CrmThemeProvider>{children}</CrmThemeProvider>
        </AntdRegistry>
      </body>
    </html>
  );
}
