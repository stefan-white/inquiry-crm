type Input = { fromAddress:string; subject?:string|null; textContent?:string|null };
type Hint = { rule:string; category:string; reason:string; action:string; inspect:boolean };
const hint=(rule:string,category:string,reason:string,action:string,inspect=false):Hint=>
  ({rule,category,reason,action,inspect});

// A recall result refers to a recipient, never to every recipient of the message.
// Keep the exact subject, including reply/forward prefixes.
export function recallResult(sender:string,title:string,body:string) {
  if(sender.trim().toLowerCase()!=="postmaster@staff.example.invalid")return null;
  const subject=/^通知[：:]\[撤回邮件成功\] (.{1,500})$/u.exec(title.trim())?.[1];
  const line=body.replace(/\s+/g," ").trim();
  const recipient=/^您好[！!] 您对邮件进行了撤回操作，结果如下[:：] 发给([a-z0-9._+-]+@staff\.example\.invalid) 的邮件撤回成功 (?:仅尝试撤回发往网易企业邮箱的邮件，不支持从其他邮箱撤回 )?若通知邮件中未找到所有邮箱的撤回状态，可在发件箱\/已发送中找到对应邮件，查看详细的撤回结果[。.]?$/iu.exec(line)?.[1];
  return subject && recipient ? {subject,recipient:recipient.toLowerCase()} : null;
}

export function noticeGuidance(input:Input):Hint|null {
  const from=input.fromAddress.trim().toLowerCase();
  const title=input.subject?.trim()||"";
  if(!title||title.length>512||/^(?:re|fw|fwd|回复|转发)\s*[:：]/i.test(title))return null;
  const raw=input.textContent||"";
  if(raw.length>32000)return null;
  const result=recallResult(from,title,raw);
  if(result)return hint("recall_result","撤回结果","回执只确认发给 "+result.recipient+" 的邮件撤回成功。",
    "其他收件人的送达情况和客户回复请分别核对。",true);
  const subject=/^通知[：:]\[邮件已被发件人撤回\] (.+)$/u.exec(title)?.[1];
  if(subject&&from==="postmaster@staff.example.invalid"&&raw.includes("该邮件已经被发件人撤回")&&
    raw.includes("邮件主题："+subject)&&raw.includes("撤回时间："))
    return hint("recipient_recall","撤回通知","这是收件人收到的撤回通知，标题引用了原邮件。",
      "查看后来收到的邮件及任务分配记录，勿据此确认接手或首联。",true);
  if(from==="notice@qiye.163.com"&&/^【账户安全】您的邮箱账号于\d{4}-\d\d-\d\d .+登录/.test(title))
    return hint("mailbox_login","邮箱安全通知","发件地址及主题符合邮箱登录提醒格式。","请在邮箱内核对登录记录。",true);

  const body=raw.replace(/https?:\/\/[^\s\]]+/gi,"").replace(/\s+/g," ").trim();
  if(/^您已收到来自 LinkedIn 的发票\/订单[。.]?$/i.test(title)&&
     /^[^@\s]+@[^@\s]+$/.test(from)&&!/@(?:[\w-]+\.)*linkedin\.com$/i.test(from)&&
     body.includes("接受询价")&&body.includes("查看资料")&&body.includes("库存和价格"))
    return hint("claimed_platform","平台来源待核","主题提到 LinkedIn，发件地址不属于该平台域名，正文又提到询价。",
      "请从已知平台入口核实买家和原始留言。保留原文，暂不据此认定订单。",true);

  // Stay with the ordinary review if a notification may contain an actual buyer message.
  if(/买家留言|买家询盘内容|采购清单|留言内容|您收到.{0,6}询盘|请.{0,6}提供报价|询价单|buyer['’]?s? message|sent you (?:a |an )?(?:message|inquiry)|message from|request for (?:quote|quotation)|\b(?:RFQ|quotation|conveyor|proforma|MOQ|RFP)\b|(?:please|could you|we need|we want).{0,60}(?:quote|price|purchase|catalog|drawing)/i.test(body+" "+title))return null;
  if(body.includes("This email was intended for")&&body.includes("Unsubscribe")&&body.includes("LinkedIn")){
    if(from==="notifications-noreply@linkedin.com"&&/^You have 1 new message$/i.test(title)&&
       /^You have 1 new message View messages:/i.test(body)&&body.includes("You are receiving LinkedIn notification emails"))
      return hint("network_message","平台消息待核","邮件提示有一条站内消息，未据此确认买家需求。",
        "到 LinkedIn 查看消息原文，核实是否涉及采购。",true);
    if(from==="messages-noreply@linkedin.com"&&(
      /^Millions of professionals are already testing their skills with LinkedIn[’']s daily puzzle games/i.test(body)||
      /^Do you know .{1,90}\? Yes, connect:/.test(body)&&body.includes("More people you may know")||
      /^.{1,60}, add interesting content to your feed\. Here are a few recommendations/.test(body)||
      /^You[’']re up to 1\.5x more likely to get profile views when you follow 5 people/.test(body)))
      return hint("network_recommendation","社交平台推荐","正文属于人脉、内容或游戏推荐。","保留原文，无需对这封推荐邮件回复。");
  }
  if(from==="mianfei@qiye.163.com"&&/^Hi[，,]外贸(?:伙伴|精英)[：:]/.test(body)&&
    body.includes("网易外贸通")&&/获客|开发海外客户|外贸大数据|营销专家|开发海外|AI助理/.test(body))
    return hint("vendor_broadcast","获客服务推广","正文介绍外贸获客或营销工具。","保留推广邮件，不据此确认买家采购。");
  if(from==="cservice@f.made-in-china.com"&&body.startsWith("中国制造网, Made-in-China.com, 弘扬中国制造 促进全球贸易")&&
    (/^【中国制造网】\d{1,2}月会员日预告/.test(title)&&body.includes("会员日")||
      title.includes("买家是否已读")&&body.includes("买供TradeMessenger消息阅读状态外显")))
    return hint("vendor_news","平台活动与功能通知","正文介绍会员活动或平台功能更新。","保留平台通知，买家询盘另行核对。");
  return null;
}
