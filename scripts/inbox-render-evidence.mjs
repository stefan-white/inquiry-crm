import {createHash} from "node:crypto";
import {simpleParser} from "mailparser";
import {parts,readBodies} from "./mail-archive-content.mjs";
import {inboxCopyCandidates,replacementOnly} from "../src/lib/customer-mail/inbox-copy.ts";

const maxBytes=2*1024*1024;
const digest=value=>createHash("sha256").update(value).digest("hex");
const email=value=>String(value??"").trim().toLowerCase();

function addresses(value) {
  if(typeof value==="string") value=JSON.parse(value);
  if(!Array.isArray(value)) throw Error("address");
  return value.map(item=>{
    const address=email(item?.address);
    if(!/^[^\s<>@]+@[^\s<>@]+$/.test(address))throw Error("address");
    return address;
  }).sort();
}
function same(actual,expected) {
  return JSON.stringify(addresses(actual))===JSON.stringify(addresses(expected));
}

export async function verifyRendering(client,p) {
  const current=()=>client.mailbox?.readOnly===true && client.mailbox.path==="INBOX" &&
    String(client.mailbox.uidValidity)===p.validity;
  if(!current()||!Number.isSafeInteger(p.uid)||p.uid<1||p.uid>4294967295||
    !p.bindingDigest||p.exactHtml||!replacementOnly(p.damaged,p.intact))throw Error("scope");
  const fetch=async query=>{
    if(!current())throw Error("folder");
    const packet=await client.fetchOne(String(p.uid),{uid:true,...query},{uid:true});
    if(!current()||packet?.uid!==p.uid)throw Error("folder");
    return packet;
  };
  const meta=await fetch({size:true,envelope:true,bodyStructure:true});
  const list=parts(meta.bodyStructure);
  if(!Number.isSafeInteger(meta.size)||meta.size<=0||meta.size>maxBytes||list.length!==1||
      list[0].type!=="text/html"||!/^utf-?8$/i.test(list[0].charset)||
      list[0].encoding.toLowerCase()!=="quoted-printable")throw Error("structure");
  const env=meta.envelope;
  if(env?.messageId!==p.mid||env.subject!==p.subject||+env.date!==+p.occurredAt||
    env.from?.length!==1||email(env.from[0].address)!==email(p.sender)||
    !same(env.to,p.leftTo)||!same(env.cc??[],p.leftCc)||env.bcc?.length)throw Error("envelope");
  const {source}=await fetch({source:{start:0,maxLength:maxBytes+3}});
  if(!Buffer.isBuffer(source)||(source.length!==meta.size&&
    !(source.length===meta.size+2&&source.subarray(-2).toString()==="\r\n")))throw Error("size");
  const mail=await simpleParser(source);
  if(mail.messageId!=="<"+p.mid+">"||mail.subject!==p.subject||+mail.date!==+p.occurredAt||
     mail.from?.value.length!==1||email(mail.from.value[0].address)!==email(p.sender)||
     !same(mail.to?.value,p.leftTo)||!same(mail.cc?.value??[],p.leftCc)||mail.bcc||
     ["message-id","from","subject","date","to"].some(k=>mail.headerLines.filter(h=>h.key===k).length!==1)||
     mail.headerLines.filter(h=>h.key==="cc").length>1||mail.attachments.length||mail.html!==p.intact)
    throw Error("raw");
  // A missing text/plain part supplies no evidence. Decode the HTML part
  // independently of the multipart message and compare all its bytes.
  const body=await fetch({bodyParts:[list[0].key]});
  const rendered=await readBodies({parts:list},body);
  if(!current()||rendered.html!==p.intact||!rendered.html.trim()||!rendered.text.trim()||
     digest(rendered.text)!==p.fallbackDigest)throw Error("html_part");
  return {wrappedId:p.id,originalId:p.other,archiveId:p.archive,bindingDigest:p.bindingDigest,
    sourceDigest:digest(source),fallbackMatches:true};
}

// Transport factory must authenticate this exact account. Only explicit IDs,
// read-only folder locks, and small bounded batches are accepted.
export async function verifyInboxRenderings(sql,owner,account,ids,connect) {
  if(!ids.length||ids.length>32||new Set(ids).size!==ids.length||
    ![owner,account,...ids].every(v=>typeof v==="string"&&/^[1-9]\d{0,19}$/.test(v)))throw Error("scope");
  const read=async()=>{
    const [rows]=await sql.query("SELECT CAST(id AS CHAR) id,CAST(account_id AS CHAR) box,uid,message_id mid,'eligible' state "+
      "FROM mail_messages WHERE user_id=? AND account_id=? AND id IN (?) AND deleted_at IS NULL",[owner,account,ids]);
    const candidates=await inboxCopyCandidates(sql,rows);
    return new Map([...candidates].filter(([,p])=>p.bindingDigest&&p.owner===owner&&p.box===account&&!p.exactHtml));
  };
  const first=await read(),verified=[],pending=[];
  const ref=first.values().next().value;
  if(!ref)return {verified,pending:ids.map(id=>({id,reason:"scope"}))};
  const client=await connect({owner,account,mailbox:ref.mailbox,port:ref.port,host:ref.host,validity:ref.validity});
  try{
    const lock=await client.getMailboxLock("INBOX",{readOnly:true});
    try{
      for(const id of ids) {
        const item=first.get(id);
        if(!item){pending.push({id,reason:"scope"});continue}
        try {verified.push(await verifyRendering(client,item))}
        catch(error){
          const reason=["scope","folder","structure","envelope","address","size","raw","html_part"].includes(error.message)?error.message:"read";
          pending.push({id,reason});
        }
      }
    }finally{lock.release()}
  }finally{await client.logout().catch(()=>client.close())}
  const current=await read();
  return {verified:verified.filter(row=>{
    if(current.get(row.wrappedId)?.bindingDigest===row.bindingDigest)return true;
    pending.push({id:row.wrappedId,reason:"changed"});return false;
  }),pending};
}

export async function saveInboxRenderings(sql,rows) {
  if(!rows.length||rows.length>32||new Set(rows.map(r=>r.wrappedId)).size!==rows.length)throw Error("scope");
  const records=rows.map(r=>{
    if(r.fallbackMatches!==true||![r.originalId,r.wrappedId,r.archiveId].every(id=>/^[1-9]\d{0,19}$/.test(id))||
      ![r.bindingDigest,r.sourceDigest].every(d=>/^[a-f0-9]{64}$/.test(d)))throw Error("receipt");
    return [r.wrappedId,r.originalId,r.archiveId,r.bindingDigest,r.sourceDigest];
  });
  // The caller owns the transaction. Replays never replace a different source digest.
  await sql.query("INSERT INTO inbox_render_evidence (wrapped_id,original_id,archive_id,binding_digest,source_digest) VALUES ? "+
    "ON DUPLICATE KEY UPDATE verified_at=verified_at",[records]);
  const [stored]=await sql.query("SELECT source_digest digest FROM inbox_render_evidence WHERE "+
    "(wrapped_id,original_id,archive_id,binding_digest,source_digest) IN (?)",[records]);
  if(stored.length!==records.length)throw Error("conflicting_receipt");
}
