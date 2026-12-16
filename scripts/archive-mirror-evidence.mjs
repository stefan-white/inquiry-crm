import { createHash } from "node:crypto";
import { simpleParser } from "mailparser";
import { parts, readBodies } from "./mail-archive-content.mjs";
import { mirrorCandidates } from "../src/lib/customer-mail/archive-mirror.ts";

const hash = value => createHash("sha256").update(value).digest("hex");
const limit = 12 * 1024 * 1024;
const email = value => String(value ?? "").trim().toLowerCase();
function recipients(parsed, raw) {
  const expected = JSON.parse(raw);
  const actual = [parsed ?? []].flat().flatMap(field => field.value);
  return Array.isArray(expected) && actual.length === expected.length &&
    actual.every((a,i) => !!email(a.address) && email(a.address) === email(expected[i]?.address));
}

async function readOriginal(client, pair, personal) {
  const uid = Number(pair.uid);
  const current = () => client.mailbox?.readOnly === true &&
    client.mailbox.uidValidity === pair.validity && client.mailbox.path === "INBOX";
  if (!Number.isSafeInteger(uid) || uid < 1 || uid > 0xffffffff || !current()) throw Error("folder_changed");
  const metadata = await client.fetchOne(String(uid), {uid:true, size:true, bodyStructure:true}, {uid:true});
  if (!current() || metadata?.uid !== uid || !metadata.bodyStructure ||
      !Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > limit) throw Error("source_pending");
  const message = await client.fetchOne(String(uid), {uid:true, source:{start:0,maxLength:limit+3}}, {uid:true});
  if (!current() || message?.uid !== uid || !Buffer.isBuffer(message.source)) throw Error("source_pending");
  const { source } = message;
  // Some servers count the final CRLF outside RFC822.SIZE. Hash every byte as received.
  if (source.length !== metadata.size &&
      !(source.length === metadata.size+2 && source.subarray(-2).toString() === "\r\n")) throw Error("source_size");
  const digest = hash(source);
  if (!personal) {
    const list = parts(metadata.bodyStructure);
    if (!list.length || list.length > 12 || new Set(list.map(p=>p.key)).size !== list.length) throw Error("body_structure");
    const body = await client.fetchOne(String(uid), {uid:true,bodyParts:list.map(p=>p.key)}, {uid:true});
    if (!current() || body?.uid !== uid) throw Error("folder_changed");
    const matches = decoded => hash(decoded.html) === pair.managedHtml && hash(decoded.text) === pair.managedText;
    const currentBody = await readBodies({parts:list},body);
    if (!matches(currentBody)) {
      if (!list.some(p=>p.options) || !matches(await readBodies({parts:list.map(p=>({...p,options:""}))},body)))
        throw Error("managed_rendering");
    }
    return digest;
  }
  const mail = await simpleParser(source);
  if (mail.messageId !== pair.messageId || mail.subject !== pair.subject || +mail.date !== +pair.occurredAt ||
      mail.from?.value.length !== 1 || !email(pair.sender) || email(mail.from.value[0].address) !== email(pair.sender) ||
      !recipients(mail.to,pair.toList) || !recipients(mail.cc,pair.ccList) ||
      ["message-id","subject","date","from"].some(key=>mail.headerLines.filter(h=>h.key===key).length!==1) ||
      hash(mail.text || "") !== pair.personalText || hash(mail.html || "") !== pair.personalHtml)
    throw Error("personal_rendering");
  return digest;
}

// Receives separately authenticated transports, never fetches a message through
// another user's session. Keep failures independent and never persist content.
export async function verifyMirrorBatch(pairs, clientFor) {
  if (!pairs.length || pairs.length > 24 || new Set(pairs.map(p=>p.personalId)).size !== pairs.length) throw Error("scope");
  const verified = [], pending = [];
  for (const [account,group] of Map.groupBy(pairs,p=>p.account)) {
    const {keeper, mailbox} = group[0];
    if (keeper === account || group.some(p=>p.keeper!==keeper || p.mailbox!==mailbox)) throw Error("scope");
    const first = new Map();
    for (const personal of [true,false]) {
      const batch = group.filter(pair=>personal || first.has(pair.personalId));
      if (!batch.length) continue;
      const client = await clientFor(personal ? account : keeper,mailbox);
      const lock = await client.getMailboxLock("INBOX",{readOnly:true});
      try {
        for (const pair of batch) {
          const {personalId,managedId,bindingDigest} = pair;
          try {
            const sourceDigest = await readOriginal(client,pair,personal);
            if (personal) first.set(personalId,sourceDigest);
            else if (sourceDigest !== first.get(personalId)) throw Error("source_mismatch");
            else verified.push({personalId,managedId,bindingDigest,sourceDigest});
          } catch (error) {
            const reason = ["source_pending","source_size","personal_rendering","managed_rendering","source_mismatch",
              "folder_changed","body_structure","missing_body_part"].includes(error.message) ? error.message : "read_failed";
            pending.push({personalId,managedId,reason});
          }
        }
      } finally { lock.release(); }
    }
  }
  return {verified,pending};
}

// Revalidate bindings after IMAP reads. A stale receipt cannot match at read time.
// Only trusted maintenance code calls this function, never an HTTP request.
export async function recordMirrorEvidence(db, viewer, ids, clientFor) {
  if (!ids.length || ids.length > 24 || new Set(ids).size !== ids.length) throw Error("scope");
  const candidates = await mirrorCandidates(db,viewer,ids);
  const missing = ids.filter(id=>!candidates.some(c=>c.personalId===id)).map(personalId=>({personalId,reason:"no_pair"}));
  if (!candidates.length) return {inserted:0,verified:[],pending:missing};
  const {verified,pending} = await verifyMirrorBatch(candidates,clientFor);
  const inserted = verified.length ? await db.$transaction(async tx=>{
    const fresh = await mirrorCandidates(tx,viewer,ids);
    if (!verified.every(row=>fresh.some(p=>p.personalId===row.personalId &&
      p.managedId===row.managedId && p.bindingDigest===row.bindingDigest))) throw Error("account_changed");
    return (await tx.archiveMirrorEvidence.createMany({data:verified,skipDuplicates:true})).count;
  }) : 0;
  return {inserted,verified,pending:[...pending,...missing]};
}
