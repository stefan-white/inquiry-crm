import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const hash = value => createHash("sha256").update(value).digest("hex");
const inboxKey = hash("INBOX");
const reject = code => { throw new Error(code); };
const normalize = x => x?.trim().toLowerCase() || "";
const addresses = xs => {
  if (!Array.isArray(xs) || xs.some(x=>!normalize(x?.address))) reject("recipient_shape");
  return xs.map(x=>normalize(x.address));
};

// Bind the two independently read non-INBOX originals to this exact CRM row.
// Neither their folder UIDs nor their current internal dates belong to INBOX.
export function receivedDigest(row) {
  return hash(JSON.stringify([String(row.id),String(row.accountId),String(row.userId),row.uid,
    row.messageId,row.fromAddress,row.subject,+row.receivedAt,addresses(row.toAddress),addresses(row.ccAddress),
    hash(row.textContent??""),hash(row.htmlContent??"")]));
}

// The donor is evidence only. Build the candidate exclusively from fields
// already held by the receiving account. Caller rechecks scope in a transaction.
export function counterpartPlan(row,box,donor,other,proof) {
  if (box.userId===other.userId || box.id===other.id || row.userId!==box.userId || row.accountId!==box.id ||
      donor.userId!==other.userId || donor.accountId!==other.id || !normalize(box.email) ||
      normalize(box.email)!==normalize(other.email) || box.status!==1 || other.status!==1 ||
      box.deletedAt || other.deletedAt || row.deletedAt || donor.version!==other.archiveGeneration ||
      (row.sourceArchiveGeneration??0)!==box.archiveGeneration || box.uidValidity!==other.uidValidity ||
      donor.validity!==box.uidValidity || !(box.uidValidity>0n) || !Number.isSafeInteger(row.uid) || row.uid<=0 ||
      row.uid!==donor.uid || donor.kind!=="inbox" || donor.folder!=="INBOX" || donor.folderKey!==inboxKey) reject("scope");
  if (!row.messageId || row.messageId!==donor.messageId || row.fromAddress!==donor.sender ||
      !row.subject || row.subject!==donor.subject || +row.receivedAt!==+donor.occurredAt ||
      !isDeepStrictEqual(row.toAddress,donor.recipients.to) || !isDeepStrictEqual(row.ccAddress,donor.recipients.cc) ||
      !row.toAddress.some(x=>normalize(x.address)===normalize(box.email)) ||
      Object.keys(donor.recipients).some(k=>!["to","cc"].includes(k)) ||
      !((row.textContent??"").trim() || (row.htmlContent??"").trim()) ||
      (row.textContent??"")!==donor.text || (row.htmlContent??"")!==donor.html) reject("original");
  if (proof.verified!==true || proof.rowHash!==receivedDigest(row) || !/^[a-f0-9]{64}$/.test(proof.rawHash) ||
      proof.rawHash!==proof.previousHash || !["custom","trash","archive","junk"].includes(proof.kind) ||
      proof.attachments!==0 || proof.parent!==false || proof.refs!==false ||
      row.isThreadReply || row.attachmentCount || row.attachmentDetails?.length ||
      donor.attachmentCount || donor.attachmentDetails?.length || row.deliveryAt || donor.mailboxAt ||
      row.dateHeader || donor.dateHeader) reject("secondary");
  return {
    userId:row.userId,accountId:row.accountId,version:box.archiveGeneration,folderKey:inboxKey,folder:"INBOX",
    kind:"inbox",validity:box.uidValidity,uid:row.uid,messageId:row.messageId,subject:row.subject,sender:row.fromAddress,
    recipients:{to:row.toAddress,cc:row.ccAddress,threadReply:false},occurredAt:row.receivedAt,
    text:row.textContent??"",html:row.htmlContent??"",mailboxAt:null,dateHeader:null,attachmentCount:0,attachmentDetails:[],
  };
}
