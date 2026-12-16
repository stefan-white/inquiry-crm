"use client";
import { Alert, Button } from "antd";
export default function ReadFailure({label, retry}: {label: string; retry: () => void}) {
  return <Alert type="error" showIcon title={label + "读取失败"} action={<Button onClick={retry}>重试</Button>} />;
}
