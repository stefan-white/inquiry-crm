import {createHash} from "node:crypto";
import {simpleParser} from "mailparser";
import {directReplyId,originalDateHeader,mailServerDate} from "../src/lib/imap/client.ts";
import {describeFetchedAttachments} from "../src/lib/imap/attachment-details.ts";
import {standardLimit as limit,recoveryLimit} from "./inbox-range-source.mjs";

const hash=value=>createHash("sha256").update(value).digest("hex");
const normalize=value=>String(value??"").trim().toLowerCase();
const folderKey=hash("INBOX");
const legacy=/^<([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-0|[0-9]{19})>$/;
const subjectKey=s=>(s||"(无主题)").replace(/[ \t]+$/,"");
const bad=reason=>{throw new Error(reason)};
function addresses(value) {
  if(!Array.isArray(value)||value.some(x=>!normalize(x?.address)))bad("recipient_shape");
  return value.map(x=>normalize(x.address));
}
function equalRecipients(stored,parsed,envelope) {
  const raw=[parsed??[]].flat().flatMap(x=>x.value);
  // The historical extractor stored an explicit empty To group as a label.
  // Verify the label and empty membership without inventing an address.
  if(raw.length===1&&Array.isArray(raw[0]?.group)&&!raw[0].group.length&&!raw[0].address&&
     normalize(raw[0].name)&&Array.isArray(stored)&&stored.length===1&&stored[0]?.address===""&&
     stored[0].name===raw[0].name&&(envelope==null||(Array.isArray(envelope)&&!envelope.length)))return true;
  const values=addresses(stored??[]);
  return JSON.stringify(values)===JSON.stringify(addresses(raw))&&JSON.stringify(values)===JSON.stringify(addresses(envelope??[]));
}

// A folder UID by itself cannot identify a historical message. Verify the
// selected mailbox, epoch, envelope, both rendered bodies and direct parent.
export async function verifyInboxSource(row,packet) {
  const {source,uid,envelope,internalDate,size}=packet;
  if(!Number.isSafeInteger(row.uid)||row.uid<=0||row.uid>0xffffffff||row.uid!==uid||
     BigInt(packet.validity)!==row.validity||BigInt(packet.account)!==row.accountId||packet.folder!=="INBOX"||
     packet.readOnly!==true||!mailServerDate(internalDate))bad("uid_or_binding");
  if(!Number.isSafeInteger(size)||size<=0||size>recoveryLimit||!Buffer.isBuffer(source)||
    !(source.length===size||(source.length===size+2&&source.subarray(-2).toString()==="\r\n")))bad("source_size");
  if(size>limit&&(!Number.isSafeInteger(packet.parts)||packet.parts<2||packet.sourceDigest!==hash(source)))bad("source_size");
  const parsed=await simpleParser(source);
  const alias=legacy.exec(row.messageId)?.[1];
  const dateAbsent=parsed.date==null&&envelope?.date==null&&!parsed.headerLines.some(h=>h.key==="date")&&
    row.dateHeader==null&&!!mailServerDate(row.receivedAt)&&!!(parsed.text?.trim()||parsed.html?.trim())&&
    packet.repeatDigest===hash(source)&&packet.repeatInternalDate===+internalDate;
  if(!row.messageId||parsed.messageId!==row.messageId||
    (envelope?.messageId!==row.messageId&&(!alias||alias!==envelope?.messageId))||
    parsed.headerLines.filter(x=>x.key==="message-id").length!==1||
    parsed.headerLines.filter(x=>["from","subject","date","in-reply-to"].includes(x.key)).some((x,i,items)=>items.findIndex(y=>y.key===x.key)!==i)||
    !normalize(row.fromAddress)||parsed.from?.value.length!==1||envelope?.from?.length!==1||
    normalize(parsed.from.value[0].address)!==normalize(row.fromAddress)||normalize(envelope.from[0].address)!==normalize(row.fromAddress)||
    (!dateAbsent&&(+parsed.date!==+row.receivedAt||+envelope.date!==+row.receivedAt))||
    (parsed.subject||"(无主题)")!==row.subject||subjectKey(envelope.subject)!==subjectKey(row.subject))bad("envelope");
  if(!equalRecipients(row.toAddress,parsed.to,envelope.to)||!equalRecipients(row.ccAddress,parsed.cc,envelope.cc)||
    parsed.bcc?.value?.length||envelope.bcc?.length)bad("recipients");
  if((parsed.text||"")!==(row.textContent||"")||(parsed.html||"")!==(row.htmlContent||""))bad("body");
  const first=parsed.inReplyTo?.trim()||"",second=envelope.inReplyTo?.trim()||"";
  const parent=directReplyId(first,second);
  if(first!==second||(!parent&&(first||second)))bad("parent");
  const threadReply=!!parent||!!parsed.references?.length;
  const dateHeader=originalDateHeader(parsed.headerLines.find(h=>h.key==="date")?.line??"");
  if((!dateHeader&&!dateAbsent)||(row.deliveryAt&&+row.deliveryAt!==+internalDate)||(row.dateHeader&&row.dateHeader!==dateHeader)||
    (row.isThreadReply!=null&&row.isThreadReply!==threadReply)||
    (row.attachmentCount!=null&&row.attachmentCount!==parsed.attachments.length))bad("metadata");
  return {digest:hash(source),data:{
    userId:row.userId,accountId:row.accountId,version:row.generation,folder:"INBOX",kind:"inbox",folderKey,
    validity:row.validity,uid,messageId:row.messageId,subject:row.subject,sender:row.fromAddress,
    recipients:{to:row.toAddress??[],cc:row.ccAddress??[],threadReply,...(parent?{inReplyTo:parent}:{})},
    // Same fallback as sync-mail-folders. No Date header means no verified sender time.
    occurredAt:dateAbsent?internalDate:row.receivedAt,mailboxAt:internalDate,dateHeader,text:parsed.text||"",html:parsed.html||"",
    attachmentCount:parsed.attachments.length,attachmentDetails:describeFetchedAttachments(parsed.attachments),
  }};
}

async function selected(db,accountId,id) {
  const box=await db.mailAccount.findFirst({where:{id:accountId,status:1,deletedAt:null},
    select:{userId:true,email:true,uidValidity:true,archiveGeneration:true,connectionVersion:true}});
  if(!box?.uidValidity||box.uidValidity<=0n)bad("binding");
  const row=await db.mailMessage.findFirst({where:{id,accountId,userId:box.userId,deletedAt:null}});
  if(!row?.uid||(row.sourceArchiveGeneration??0)!==box.archiveGeneration)bad("generation");
  const duplicates=await db.mailMessage.count({where:{accountId,userId:box.userId,uid:row.uid,deletedAt:null}});
  if(duplicates!==1)bad("ambiguous_uid");
  const alias=legacy.exec(row.messageId)?.[1];
  if(alias&&await db.mailMessage.count({where:{accountId,messageId:alias}}))bad("ambiguous_alias");
  return {...row,validity:box.uidValidity,generation:box.archiveGeneration,connection:box.connectionVersion,mailbox:box.email};
}
const fingerprint=row=>hash(JSON.stringify(row,(_,x)=>typeof x==="bigint"?String(x):
  x && typeof x==="object" && !Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x));

// No implicit scan, collection cursor advance, message creation or task intake.
// The caller supplies a bounded, explicitly selected batch. Any mismatch rolls back the batch.
export async function restoreVerifiedInbox(db,items,readSource) {
  if(!Array.isArray(items)||!items.length||items.length>20||
    items.some(i=>typeof i.id!=="bigint"||i.id<=0n||typeof i.accountId!=="bigint"||i.accountId<=0n)||
    new Set(items.map(i=>i.id)).size!==items.length)bad("scope");
  const planned=[];
  for(const {id,accountId} of items){
    const row=await selected(db,accountId,id);
    const packet=await readSource({id,accountId,uid:row.uid,validity:row.validity,mailbox:row.mailbox});
    if(packet.size>limit&&items.length>2)bad("large_scope");
    const checked=await verifyInboxSource(row,packet);
    planned.push({id,accountId,mailbox:normalize(row.mailbox),binding:fingerprint(row),...checked});
  }
  const physical=new Map();
  for(const p of planned){
    const key=JSON.stringify([p.mailbox,String(p.data.validity),p.data.uid]);
    const prior=physical.get(key);
    if(prior&&(prior.digest!==p.digest||+prior.data.mailboxAt!==+p.data.mailboxAt))bad("mirror_mismatch");
    physical.set(key,p);
  }
  return db.$transaction(async tx=>{
    const results=[];
    const accounts=[...new Set(planned.map(p=>p.accountId))].sort((a,b)=>a<b?-1:1);
    for(const account of accounts)await tx.$queryRaw`SELECT id FROM mail_accounts WHERE id=${account} FOR UPDATE`;
    for(const {id,accountId,binding,data,digest} of planned){
      await tx.$queryRaw`SELECT id FROM mail_messages WHERE id=${id} AND account_id=${accountId} FOR UPDATE`;
      if(fingerprint(await selected(tx,accountId,id))!==binding)bad("changed");
      const alias=legacy.exec(data.messageId)?.[1];
      const prior=await tx.mailFolderMessage.findMany({where:{accountId,version:data.version,kind:"inbox",
        OR:[{folderKey,validity:data.validity,uid:data.uid},{messageId:data.messageId},...(alias?[{messageId:alias}]:[])]},take:2});
      if(prior.length){
        if(prior.length!==1||Object.keys(data).some(k=>fingerprint(prior[0][k])!==fingerprint(data[k])))bad("archive_conflict");
        results.push({id,archive:prior[0].id,inserted:false,digest});
      }else{
        const archived=await tx.mailFolderMessage.create({data,select:{id:true}});
        results.push({id,archive:archived.id,inserted:true,digest});
      }
    }
    return results;
  },{timeout:30000});
}
