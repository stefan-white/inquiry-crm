import { createHash } from "node:crypto";
import type { Original } from "./types";

export type ReceiptProof = { key: string; plain: string | null };
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

// A delivery ID identifies a notification only. Never link a customer or
// infer a purchase from this token, the subject, or the shared platform mailbox.
export function receiptProof(row: Original & {uid?:number; attachmentCount?:number|null}, sender: string): ReceiptProof | undefined {
  if (!/^(?:feedback@(?:service|email|notice)|credit@notice)\.alibaba\.com$/.test(sender) ||
      !row.uid || row.uid < 1 || row.kind !== "inbox" || row.attachmentCount || !row.mid ||
      !row.subject || !row.html || row.html.length>=28000 || (row.text?.length??0)>=16000 ||
      !/<\/html>\r?\n?$/.test(row.html)) return;
  const html=row.html.replace(/\r?\n$/,"");
  const pick=(field:string,pattern:RegExp)=>{
    const tokens=new Set([...html.matchAll(new RegExp("[?&;]crm_mtn_tracelog_"+field+"=([^&\\s\"'<>]+)","g"))].map(m=>m[1]));
    const [value]=tokens;
    return tokens.size===1 && pattern.test(value) ? value : undefined;
  };
  const log=pick("log_id",/^[0-9]{8,20}$/);
  const task=pick("task_id",/^[a-zA-Z0-9_-]{12,64}$/);
  if (!log || !task) return;
  function recipients(value:unknown) {
    if(typeof value==="string"){
      try{value=JSON.parse(value);}catch{return null;}
    }
    if(!Array.isArray(value)) return null;
    const addresses:string[]=[];
    for(const x of value){
      if(typeof x?.address!=="string" || !/^[^\s<>@]+@[^\s<>@]+$/.test(x.address))return null;
      addresses.push(x.address.toLowerCase());
    }
    return addresses.sort();
  }
  const to=recipients(row.to),cc=recipients(row.cc??[]);
  if(!to?.length || !cc)return;
  return {key:sha(JSON.stringify(["alibaba-notice-v1",log,task,sender,row.subject,row.at.toISOString(),to,cc,sha(html)])),
    plain:row.text?.trim()?sha(row.text):null};
}

// Inputs must already be authorized, same-owner originals with verified
// mailbox generations. Multiple copies inside one binding remain ambiguous.
export function receiptGroups<T>(items:T[],proof:(item:T)=>ReceiptProof|undefined,box:(item:T)=>string) {
  const groups=Map.groupBy(items,(item,index)=>proof(item)?.key??"single/"+index);
  return [...groups.values()].flatMap(group=>{
    const texts=new Set(group.map(row=>proof(row)?.plain).filter(Boolean));
    return group.length>1 && (new Set(group.map(box)).size!==group.length || texts.size>1)
      ? group.map(row=>[row]) : [group];
  });
}
