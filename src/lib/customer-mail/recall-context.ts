import type { Prisma } from "@/generated/prisma/client";
import { recallResult } from "./notice-guidance";

type Sent = {id:bigint;subject:string;occurredAt:Date;sender:string;recipients:unknown;text:string;html:string};
type Receipt = {accountId:bigint;version:number;sender:string;subject:string;occurredAt:Date;text:string;kind:string};
function direct(value:unknown,key:"to"|"cc") {
  const list=(value as {to?:unknown;cc?:unknown}|null)?.[key];
  if(!Array.isArray(list))return null;
  const addresses:string[]=[];
  for(const item of list){
    const address=typeof item?.address==="string"?item.address.trim().toLowerCase():"";
    if(!/^[^\s<>@]+@[^\s<>@]+$/.test(address))return null;
    addresses.push(address);
  }
  return addresses;
}

const windowMs=10*60*1000;
// An exact subject and a single nearby match are navigation hints, never
// delivery evidence, an ownership change, or permission to close a task.
export function nearbySent(receipt:Receipt,box:string,letters:Sent[]) {
  const recall=recallResult(receipt.sender,receipt.subject,receipt.text);
  if(receipt.kind!=="inbox"||!recall||letters.length>30)return null;
  const candidates=letters.filter(x=>x.subject===recall.subject&&x.sender.toLowerCase()===box.toLowerCase()&&
    Math.abs(+receipt.occurredAt-+x.occurredAt)<=windowMs);
  const before=candidates.filter(x=>+x.occurredAt<+receipt.occurredAt&&
    (["to","cc"] as const).some(k=>direct(x.recipients,k)?.includes(recall.recipient)));
  if(before.length!==1)return null;
  const prior=before[0];
  const to=direct(prior.recipients,"to"),cc=direct(prior.recipients,"cc");
  if(!to?.length||!cc)return null;
  const copied=cc.includes(recall.recipient);
  if(copied&&to.includes(recall.recipient))return null;
  const follow=copied||to.length!==1||cc.length||!/^F(?:w|wd)\s*[:：]|^转发\s*[:：]/i.test(prior.subject)||
      !prior.text.trim()?[]:candidates.filter(x=>{
    const target=direct(x.recipients,"to");
    return +x.occurredAt>+receipt.occurredAt&&x.text===prior.text&&x.html===prior.html&&
      target?.length===1&&target[0]!==recall.recipient&&target[0].endsWith("@staff.example.invalid")&&direct(x.recipients,"cc")?.length===0;
  });
  return {prior:prior.id,copied,after:follow.length===1?follow[0].id:null};
}

export async function readRecallContext(db:Pick<Prisma.TransactionClient,"mailAccount"|"mailFolderMessage">,userId:bigint,receipt:Receipt){
  const recall=recallResult(receipt.sender,receipt.subject,receipt.text);
  if(receipt.kind!=="inbox"||!recall)return null;
  const account=await db.mailAccount.findFirst({
    where:{id:receipt.accountId,userId,status:1,deletedAt:null,archiveGeneration:receipt.version},select:{email:true}
  });
  if(!account)return null;
  const letters=await db.mailFolderMessage.findMany({
    where:{accountId:receipt.accountId,userId,version:receipt.version,kind:"sent",sender:account.email,
      subject:recall.subject,occurredAt:{gte:new Date(+receipt.occurredAt-windowMs),lte:new Date(+receipt.occurredAt+windowMs)}},
    select:{id:true,subject:true,sender:true,recipients:true,text:true,html:true,occurredAt:true},
    orderBy:{id:"asc"},take:31
  });
  return nearbySent(receipt,account.email,letters);
}
