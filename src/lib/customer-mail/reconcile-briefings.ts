import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdir,readFile,writeFile,rename,unlink,link } from "node:fs/promises";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getTeamUserContext } from "@/lib/team-permissions";
import { maskForModel } from "@/lib/ai-model";
import { readMorningInquiries,shanghaiDay,type Inquiry } from "./daily";
import { createFirstContactTasks } from "./first-contact-intake";
import { readCalendarInquiryAnchors } from "./first-contact";
import { isReplySubject } from "./operator-forwards";
import { digest } from "./classify";
import { emailAddress, publicMailboxes, forwarded, automaticPeer } from "./identity";
import { localFolder } from "./store";
import { operationsAccess } from "./query";
import { briefingScope, readEditorialNote, type EditorialNote } from "./briefing";
import { validEdition,expectedWindow,isAutomaticNotice,reportError } from "./briefing-health";
import { evidenceDigest } from "./morning-report";
import { morningPriority } from "./morning-priority";

const dayMs=86400000;
export const reportDate=(at:string)=>shanghaiDay(new Date(Date.parse(at)+dayMs-540*60000));
export async function atomicNote(path:string,data:unknown) {
  const tmp=path+"."+randomUUID();
  try {
    await writeFile(tmp,JSON.stringify(data),{flag:"wx",mode:0o600});
    await rename(tmp,path);
  } finally { await unlink(tmp).catch(()=>{}); }
}

export async function supplementDay(dir:string,day:string,items:Inquiry[],prior:EditorialNote|null,now:Date) {
  const direct=items.filter(i=>i.kind!=="转发线索").length, forwards=items.length-direct;
  const original=prior?.points.find(p=>p.title.includes("入库概况"))?.action.match(/(\d+) 条直接询盘，另有 (\d+) 条转发线索/);
  const hash=evidenceDigest(items);
  const changed=prior?.evidenceDigest ? hash!==prior.evidenceDigest :
    !original || +original[1]!==direct || +original[2]!==forwards;
  const file=join(dir,"reconciled.json");
  const raw=await readFile(file,"utf8").catch(e=>{if(e.code!=="ENOENT")throw e; return null;});
  if (raw===null && !changed) return false;
  if(raw!==null){
    const priorCopy=validEdition(JSON.parse(raw),day,true);
    if(!priorCopy) throw Error("已有早报校验失败");
    if(priorCopy.evidenceDigest===hash) return false;
    await link(file,join(dir,"reconciled-"+digest(raw)+".json")).catch(e=>{if(e.code!=="EEXIST")throw e;});
  }
  const priority=(i:Inquiry)=>morningPriority({label:i.kind,subject:i.originalSubject,detail:i.need,newInquiry:i.kind!=="转发线索"});
  const note:EditorialNote={
    inquiryChannel:"direct",generatedAt:now.toISOString(),window:expectedWindow(day),evidenceDigest:hash,
    source:(prior?"原窗口复核":"缺期补报")+" · 按 "+shanghaiDay(now)+" 已入库证据重算",
    points:[{title:"复核后直接询盘 "+direct+" 条，转发线索 "+forwards+" 条",
      action:(original?"原稿直接询盘 "+original[1]+" 条，转发线索 "+original[2]+" 条。":"未找到完整原稿。")+
        "以下是本期完整询盘清单，不能与原稿相加。仅反映现有证据，不推断当时的跟进情况。"},
      ...[...items].sort((a,b)=>priority(a)-priority(b)).map(i=>({
        title:i.kind+" · "+maskForModel(i.originalSubject||i.title||"核对原件",100),
        action:maskForModel(i.need||"请核对原件",400)+(i.nextStep?"。"+maskForModel(i.nextStep,180):""),
        references:[{href:i.href,label:"核对原件 · "+new Date(Date.parse(i.at)+480*60000).toISOString().slice(5,16).replace("T"," ")}],
      }))],
  };
  if(!validEdition(note,day,true)) throw Error("补报内容无效");
  await mkdir(dir,{recursive:true,mode:0o700});
  await atomicNote(file,note);
  return true;
}

type Box={id:bigint;userId:bigint;email:string;archiveGeneration:number;connectionVersion:number};
export async function attachConfirmedOriginal(owner:bigint,box:Box,i:Inquiry) {
  const peer=emailAddress(i.peer), mid=i.originalMessageId, subject=i.originalSubject;
  if(box.userId!==owner || !publicMailboxes().has(emailAddress(box.email)) || i.mailbox!==emailAddress(box.email) ||
    i.kind!=="邮件询盘" || i.source!=="客户直接来信" || !peer || automaticPeer(peer) || !mid || !/^<[^<>\s@]+@[^<>\s@]+>$/.test(mid) ||
    peer!==emailAddress(i.originalSender||"") || !subject || !i.need.trim() ||
    isReplySubject(subject) || forwarded.test(subject) || isAutomaticNotice(subject) || i.repeatOriginal) return false;
  return prisma.$transaction(async tx=>{
    const [active]=await tx.$queryRaw<{id:bigint}[]>`SELECT b.id FROM mail_accounts b JOIN collection_plans p
      ON p.account_id=b.id AND p.user_id=b.user_id AND p.enabled=TRUE AND p.connection_version=b.connection_version
      WHERE b.id=${box.id} AND b.user_id=${owner} AND b.archive_generation=${box.archiveGeneration}
        AND b.connection_version=${box.connectionVersion} AND b.status=1 AND b.deleted_at IS NULL AND b.email=${box.email} FOR UPDATE`;
    if(!active) return false;
    const originals=await tx.mailMessage.findMany({where:{messageId:mid,userId:owner,deletedAt:null},take:2,
      select:{id:true,messageId:true,accountId:true,fromAddress:true,receivedAt:true,subject:true,
        sourceArchiveGeneration:true,isThreadReply:true,deliveryAt:true}});
    const m=originals[0];
    if(originals.length!==1 || m.accountId!==box.id || m.messageId!==mid || m.isThreadReply ||
      (m.sourceArchiveGeneration??0)!==box.archiveGeneration || emailAddress(m.fromAddress)!==peer ||
      m.subject!==subject || +m.receivedAt!==Date.parse(i.at)) return false;
    const url=new URL(i.href,"http://localhost");
    const id=url.searchParams.get("id");
    if(!id || !/^\d+$/.test(id)) return false;
    const archiveId=url.pathname==="/dashboard/mail/archive"?BigInt(id):null;
    if(archiveId){
      const archive=await tx.mailFolderMessage.findFirst({where:{id:archiveId,accountId:box.id,userId:owner,kind:"inbox",
        version:box.archiveGeneration,occurredAt:m.receivedAt,replyHeaderKey:null},select:{messageId:true,sender:true,subject:true}});
      if(!archive || archive.messageId!==mid || emailAddress(archive.sender)!==peer || archive.subject!==subject ||
        m.isThreadReply!==false || !m.deliveryAt) return false;
    } else if(url.searchParams.get("source")!=="inbox" || BigInt(id)!==m.id) return false;
    const base={userId:owner,accountId:box.id,generation:box.archiveGeneration,occurredAt:m.receivedAt,subject:subject.slice(0,500)};
    const prior=await tx.inquiryMailEvent.findMany({where:{...base,type:{in:["ask","in","possible","inquiry"]}},
      select:{peer:true,type:true,fingerprint:true,replyParent:true,archiveId:true}});
    const source=prior.filter(e=>!e.archiveId && !e.replyParent && emailAddress(e.peer)===peer);
    if(source.length!==1 || source[0].type==="inquiry" || await tx.firstContactTask.count({where:{sourceUserId:owner,sourceMessageId:m.id}})) return false;
    if(await tx.firstContactTask.count({where:{sourceUserId:owner,peer,doneAt:null}})) return false;
    const event={...base,peer,type:"inquiry",archiveId,reason:"日报确认询盘，保留收件初判",
      fingerprint:digest(JSON.stringify(["confirmed-intake-v1",mid,peer]))};
    // A separate anchor preserves the original immutable event. Never invent acceptance or contact.
    await tx.inquiryMailEvent.create({data:event});
    await createFirstContactTasks(tx,box,[{event,messageId:mid,soleRecipient:null}],[m]);
    const task=await tx.firstContactTask.findFirst({where:{sourceUserId:owner,sourceMessageId:m.id,peer},select:{id:true}});
    if(!task) throw Error("首联任务未创建");
    await tx.operatorForwardReceipt.updateMany({where:{userId:owner,status:"task_pending",taskId:null,matterId:null,
      requestHref:i.href,forwardDigest:{not:null}},data:{retryAt:new Date()}});
    return true;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}

export async function reconcile(now=new Date()) {
  const uid=process.env.CRM_MORNING_USER_ID;
  if(!uid) return;
  const ctx=await getTeamUserContext({userId:uid,username:"",email:"",role:"user"});
  if(!ctx?.isCompanyManager || !(await operationsAccess(ctx))) throw Error("运营用户不可用");
  const boxes=await prisma.mailAccount.findMany({where:{userId:ctx.userId,status:1,deletedAt:null},orderBy:{id:"asc"},
    select:{id:true,userId:true,email:true,archiveGeneration:true,connectionVersion:true}});
  const scope=briefingScope(ctx,boxes);
  const start=new Date(Date.parse(shanghaiDay(now)+"T09:00:00+08:00")-31*dayMs);
  const data=await readMorningInquiries(ctx,start,now,{channel:"direct",includeWhatsApp:true});
  if(data.state!=="ready") throw Error("归档未就绪");
  const root=join(localFolder(),"daily-briefings",scope);
  const days:string[]=[],errors:string[]=[];
  if(!boxes.length) throw Error("运营用户不可用");
  for(let at=+start+dayMs; at<=+now-5*60000;at+=dayMs){
    const day=shanghaiDay(new Date(at));
    try{
      const prior=await readEditorialNote({scope,day},"ai-morning.json",true);
      if(!prior && day===shanghaiDay(now)) continue;
      if(await supplementDay(join(root,day),day,data.items.filter(i=>reportDate(i.at)===day),prior,now)) days.push(day);
    } catch(e){errors.push(day);reportError("早报写入",e,day);}
  }
  const tasks=await readCalendarInquiryAnchors(ctx,now);
  const review:{href:string;reason:string;at:string}[]=[];
  let added=0;
  for(const i of data.items){
    if(i.kind!=="邮件询盘" || i.source!=="客户直接来信") continue;
    const peer=emailAddress(i.peer);
    const same=tasks.filter(t=>t.messageId===i.originalMessageId && emailAddress(t.sender)===emailAddress(i.originalSender||""));
    const box=boxes.find(b=>emailAddress(b.email)===i.mailbox && publicMailboxes().has(i.mailbox));
    const reply=isReplySubject(i.originalSubject||"");
    if(same.length===1 && emailAddress(same[0].peer)===peer){
      const task=same[0];
      if(!task.assigneeId && !task.doneAt) review.push({href:"/dashboard/followups/first-contact?task="+task.id,at:i.at,reason:"首联待指派，请核对转发与线下联系"});
      continue;
    }
    const other=tasks.some(t=>emailAddress(t.peer)===peer && !t.doneAt);
    if(box && !other && !same.length && !reply){
      try{if(await attachConfirmedOriginal(ctx.userId,box,i)){
        added++; review.push({href:i.href,at:i.at,reason:"已补建首联，等待核对转发或分配"});continue;}}
      catch(e){reportError("首联任务",e);errors.push("intake");}
    }
    review.push({href:i.href,at:i.at,reason:reply?"回复往来，核对是否补充已有采购":other?"已有在办事项，核对是否新采购":"原件或归属待核，暂未自动派单"});
  }
  await mkdir(root,{recursive:true,mode:0o700});
  await atomicNote(join(root,"review.json"),{checked:now.toISOString(),review,errors:errors.length});
  return {days,added,errors,review:review.length};
}
