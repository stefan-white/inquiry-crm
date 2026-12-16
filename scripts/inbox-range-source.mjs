import {createHash} from "node:crypto";

export const standardLimit=6*1024*1024;
export const recoveryLimit=40*1024*1024;
const part=4*1024*1024,overlap=64;
const check=(value,reason)=>{if(!value)throw new Error(reason)};

// Caller already holds an EXAMINE lock and has independently matched the envelope.
// Overlap each fetch so an ignored or shifted origin cannot silently splice a message.
export async function readLargeInbox(client,expected) {
  const {uid,size,validity,account,messageId}=expected;
  check(Number.isSafeInteger(uid)&&uid>0&&uid<=0xffffffff&&Number.isSafeInteger(account)&&account>0&&
    /^[1-9]\d*$/.test(String(validity))&&!!messageId&&Number.isSafeInteger(size)&&size>standardLimit&&size<=recoveryLimit,"range_scope");
  function selected(){
    const box=client.mailbox;
    check(box?.readOnly===true&&box.path==="INBOX"&&String(box.uidValidity)===String(validity),"range_binding");
  }
  async function get(query){
    selected();
    const packet=await client.fetchOne(String(uid),{uid:true,size:true,internalDate:true,...query},{uid:true});
    selected();
    check(packet?.uid===uid&&packet.size===size&&packet.internalDate instanceof Date&&Number.isFinite(+packet.internalDate),"range_metadata");
    return packet;
  }
  const head=await get({envelope:true});
  check(head.envelope?.messageId===messageId,"range_message");
  const buffer=Buffer.alloc(size+2);
  let cursor=0,parts=0;
  while(cursor<size){
    const start=cursor?cursor-overlap:0;
    const count=Math.min(part,size-start);
    const last=start+count===size;
    const p=await get({source:{start,maxLength:count+(last?3:0)}});
    const bytes=p.source;
    check(+p.internalDate===+head.internalDate&&Buffer.isBuffer(bytes),"range_source");
    check(bytes.length===count||(last&&bytes.length===count+2&&bytes[count]===13&&bytes[count+1]===10),"range_length");
    check(!cursor||buffer.subarray(start,cursor).equals(bytes.subarray(0,overlap)),"range_overlap");
    bytes.copy(buffer,start);
    cursor=start+bytes.length;
    parts++;
  }
  const tail=await get({envelope:true});
  check(+tail.internalDate===+head.internalDate&&JSON.stringify(tail.envelope)===JSON.stringify(head.envelope),"range_changed");
  const source=buffer.subarray(0,cursor);
  return {account,folder:"INBOX",readOnly:true,uid,validity:String(validity),size,internalDate:head.internalDate,
    envelope:head.envelope,source,parts,sourceDigest:createHash("sha256").update(source).digest("hex")};
}
