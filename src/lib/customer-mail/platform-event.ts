export type PlatformEvent = {
  kind: "assignment" | "order" | "logistics" | "closed";
  label: string;
  orderId?: string;
  next: string;
};

// A platform order or assignment can require action even though it is not
// a new buyer inquiry. Never infer a sale, CRM owner or delivery from these.
export function platformEvent(sender: string, subject: string, body: string): PlatformEvent | null {
  const title = subject.trim();
  const text = body.replace(/https?:\/\/[^\s\]]+/gi, "").replace(/\[\]/g, "").replace(/\s+/g, " ").trim();
  if (/^feedback@(?:email|notice|service)\.alibaba\.com$/.test(sender) &&
      /^【Alibaba Notification】Your manager has assigned you an inquiry from \S[^\r\n]{0,180}$/.test(title) &&
      /^(?:www\.Alibaba\.com )?Trade Center (?:IP:[0-9*]{1,3}(?:\.[0-9*]{1,3}){3} )?重要提示 Notice /.test(text) && text.includes("请勿直接回复该邮件") &&
      /立即回复 安装阿里卖家APP [，,]随时随地回复买家/.test(text) &&
      text.includes("Email Setting") && !/买家留言|buyer(?:'s)? message|\[Message\]/i.test(text)) {
    return {kind:"assignment",label:"平台内部分配",next:"到平台查看被分配的原询盘，另核实 CRM 负责人。"};
  }
  if (sender !== "credit@notice.alibaba.com") return null;
  const match = /^【信用保障订单(\d{18})】(生意来了！买家向您下了一笔订单(?:，请尽快确认)?！|生意来了！买家向您下了一个订单，需要您确认物流！|您的信用保障订单已关闭)$/.exec(title);
  if (!match || !text.startsWith("信用保障服务 "+title+" 尊敬的") ||
      !text.includes("查看订单详情") || !/产品名称 数量 单价 总价/.test(text) ||
      !text.includes("订单总价") || /买家留言|买家备注|buyer(?:'s)? message|\[Message\]/i.test(text)) return null;
  const orderId = match[1];
  const numbers = [...text.matchAll(/(?:信用保障订单|订单编号(?:为)?[:：]?)\s*(\d+)/g)].map(x=>x[1]);
  if (numbers.length < 3 || numbers.some(n=>n!==orderId) ||
      !text.includes("订单编号: "+orderId) || !text.includes("买家")) return null;
  if (match[2].endsWith("已关闭")) {
    return text.includes("信用保障订单"+orderId+"已关闭")
      ? {kind:"closed",label:"平台订单已关闭",orderId,next:"核对原订单记录及尚未处理的事项。"} : null;
  }
  if (match[2].includes("物流")) {
    return text.includes("该订单需要您确认物流")
      ? {kind:"logistics",label:"平台订单待确认物流",orderId,next:"到平台核对该订单的物流要求和当前状态。"} : null;
  }
  if (!text.includes("向您下了一笔信用保障订单"+orderId) && !text.includes("发起的一笔信用保障订单"+orderId)) return null;
  return {kind:"order",label:"平台下单通知",orderId,next:"查看平台订单是否已确认，另核实付款及成交依据。"};
}

export function platformReviewHint(sender: string, subject: string, body: string) {
  if (/^feedback@(?:email|notice|service)\.alibaba\.com$/.test(sender) &&
      /^You received new messages from buyers yesterday\. Please check your messages\.?$/i.test(subject.trim()) &&
      /sent you messages yesterday/i.test(body.replace(/\s+/g, " ")))
    return "昨日消息汇总可能包含多名买家或双方回复。请对照平台会话，核实是否有独立的新需求。";
  if (/^feedback@(?:email|notice|service)\.alibaba\.com$/.test(sender) &&
      /^【Alibaba Inquiry Notification】.* has sent you an inquiry$/i.test(subject.trim()) &&
      /\[Message\]\s*Email Setting/.test(body.replace(/https?:\/\/[^\s\]]+/gi,"").replace(/\[\]/g,"")))
    return "正文的买家留言位置只有 [Message]。请在平台查看完整留言后判断采购需求。";
}
