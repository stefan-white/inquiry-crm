"use client";

import type { ReactNode } from "react";
import { App as AntdApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN.js";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";

const CRM_PRIMARY = "#422874";
const CRM_ACCENT = "#EE9000";

dayjs.locale("zh-cn");

export default function CrmThemeProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: CRM_PRIMARY,
          colorInfo: CRM_PRIMARY,
          colorLink: CRM_PRIMARY,
          colorWarning: CRM_ACCENT,
          colorSuccess: CRM_PRIMARY,
          colorSuccessBg: "#F2EFF9",
          colorSuccessBorder: "#DDD3EE",
          colorBgLayout: "#F5F6FA",
          colorText: "#221F31",
          colorTextSecondary: "#656477",
          colorBorder: "#DBDAE5",
          colorBorderSecondary: "#E6E6EE",
          fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
          controlHeight: 36,
          fontSizeHeading1: 28,
          fontSizeHeading2: 20,
          fontSizeHeading3: 17,
          borderRadius: 8,
          wireframe: false,
        },
        components: {
          Button: {
            primaryShadow: "0 2px 4px rgba(66, 40, 116, 0.10)",
          },
          Table: { headerBg: "#f6f6fa", rowHoverBg: "#faf8fe", cellPaddingBlock: 14 },
          Card: { headerFontSize: 17, bodyPadding: 22 },
          Menu: {
            darkItemSelectedBg: CRM_ACCENT,
            darkItemHoverBg: "rgba(238, 144, 0, 0.18)",
            darkItemColor: "rgba(255, 255, 255, 0.82)",
            darkItemSelectedColor: "#FFFFFF",
          },
          Segmented: {
            itemSelectedBg: CRM_PRIMARY,
            itemSelectedColor: "#FFFFFF",
          },
        },
      }}
    >
      <AntdApp>{children}</AntdApp>
    </ConfigProvider>
  );
}
