import { simpleParser } from "mailparser";

// Only restore a truncated envelope when the same fetched message has one
// unambiguous Subject header and its decoded value extends the entire prefix.
export async function archiveSubject(envelope, headers) {
  const subject = envelope || "(无主题)";
  if (!Buffer.isBuffer(headers) || headers.length > 65536 ||
      (subject.length !== 512 && Buffer.byteLength(subject) !== 512 && [...subject].length !== 512))
    return subject;
  try {
    const parsed = await simpleParser(Buffer.concat([headers, Buffer.from("\r\n\r\n")]), {
      skipTextToHtml: true, skipImageLinks: true,
    });
    const full = parsed.subject;
    if (parsed.headerLines.filter(h => h.key === "subject").length === 1 &&
        full && full.length > subject.length && full.length <= 1000 &&
        full.startsWith(subject) && !/\p{Cc}/u.test(full)) return full;
  } catch {
    // A malformed optional header must not prevent archiving the envelope.
  }
  return subject;
}

// Recreate only recognized MIME options, never interpolate raw IMAP parameters.
function plainOptions(node) {
  if (node.type.toLowerCase() !== "text/plain" ||
      String(node.parameters?.format).toLowerCase() !== "flowed") return "";
  return String(node.parameters?.delsp).toLowerCase() === "yes"
    ? "; format=flowed; delsp=yes"
    : "; format=flowed";
}

export function parts(node, out = []) {
  if (
    !node ||
    node.disposition?.toLowerCase() === "attachment" ||
    node.parameters?.name ||
    node.dispositionParameters?.filename
  )
    return out;
  if (
    node.childNodes?.length &&
    node.type.toLowerCase().startsWith("multipart/")
  )
    for (const child of node.childNodes) parts(child, out);
  else if (["text/plain", "text/html"].includes(node.type.toLowerCase()))
    out.push({
      key: node.part || "1",
      type: node.type.toLowerCase(),
      charset: node.parameters?.charset || "utf-8",
      options: plainOptions(node),
      encoding: node.encoding || "8bit",
    });
  return out;
}
const clean = (s) => String(s).replace(/[^a-zA-Z0-9._-]/g, "");
export async function readBodies(meta, msg) {
  let text = "",
    html = "";
  for (const p of meta.parts) {
    const bytes = msg?.bodyParts?.get(p.key);
    if (!Buffer.isBuffer(bytes)) throw Error("missing_body_part");
    const mime = Buffer.concat([
      Buffer.from(
        "Content-Type: " +
          p.type +
          '; charset="' +
          clean(p.charset) +
          '"' + p.options + "\r\nContent-Transfer-Encoding: " +
          clean(p.encoding) +
          "\r\n\r\n",
      ),
      bytes,
    ]);
    const decoded = await simpleParser(mime, {
      skipImageLinks: true,
      skipTextToHtml: true,
    });
    if (p.type === "text/plain")
      text += (text ? "\n" : "") + (decoded.text || "");
    else html += (html ? "\n" : "") + (decoded.html || "");
    if (!text && p.type === "text/html" && decoded.text)
      meta.fallback = decoded.text;
  }
  return { text: text || meta.fallback || "", html };
}
