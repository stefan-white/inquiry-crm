import type { ImapFlow, MessageStructureObject } from "imapflow";
import type { Attachment } from "mailparser";
import { z } from "zod";

const maxItems = 20;
const maxTextBytes = 64 * 1024;
const maxArchivePreviews = 4;
const maxTransferBytes = 256 * 1024;
const maxPdfBytes = 2 * 1024 * 1024;
const maxPdfTransferBytes = 3 * 1024 * 1024;
const lineEndingBytes = 2;
export const attachmentPreviewLength = 3000;
const textTypes = new Set(["text/plain", "text/csv", "text/tab-separated-values"]);

const attachmentDetails = z.array(z.object({
  name: z.string().max(255).nullable(),
  mime: z.string().max(128),
  status: z.enum(["not_fetched", "unsupported", "size_limit", "fetch_failed", "decode_failed", "preview", "no_text", "protected"]),
  preview: z.string().max(attachmentPreviewLength).optional(),
})).max(maxItems);

export type AttachmentDetails = z.infer<typeof attachmentDetails>;
type Detail = AttachmentDetails[number];
type PdfReader = (bytes: Buffer) => Promise<Pick<Detail, "status" | "preview">>;

export function isPdfAttachment(item: Pick<Detail, "mime" | "name">) {
  return item.mime === "application/pdf" || (item.mime === "application/octet-stream" && !!item.name?.match(/\.pdf$/i));
}

function descriptor(name: string | undefined, mime: string) {
  return { name: name?.trim().slice(0, 255) || null, mime: mime.toLowerCase().slice(0, 128) };
}

function textPreview(detail: ReturnType<typeof descriptor>, bytes: Buffer): Detail {
  if (bytes.length > maxTextBytes) return { ...detail, status: "size_limit" };
  try {
    const preview = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (preview.includes("\0")) return { ...detail, status: "decode_failed" };
    return { ...detail, status: "preview", preview: preview.slice(0, attachmentPreviewLength) };
  } catch {
    return { ...detail, status: "decode_failed" };
  }
}

export function describeFetchedAttachments(attachments: Attachment[]): AttachmentDetails {
  return attachments.slice(0, maxItems).map(attachment => {
    const detail = descriptor(attachment.filename, attachment.contentType);
    return textTypes.has(detail.mime) ? textPreview(detail, attachment.content) : { ...detail, status: "unsupported" };
  });
}

export function describeArchiveAttachments(structure: MessageStructureObject) {
  const details: AttachmentDetails = [];
  const parts: { key: string; index: number; size?: number; encoding: string; ascii: boolean; pdf: boolean }[] = [];
  let count = 0;
  function inspect(node: MessageStructureObject) {
    const name = node.dispositionParameters?.filename || node.parameters?.name;
    if (name || node.disposition?.toLowerCase() === "attachment") {
      count++;
      if (details.length >= maxItems) return;
      const detail = descriptor(name, node.type);
      const index = details.length;
      details.push({ ...detail, status: "not_fetched" });
      const pdf = isPdfAttachment(detail);
      if (!pdf && !textTypes.has(detail.mime)) return;
      const charset = node.parameters?.charset?.trim().toLowerCase();
      const encoding = node.encoding?.trim().toLowerCase() ?? "7bit";
      if ((!pdf && charset && !["utf-8", "utf8", "us-ascii", "ascii"].includes(charset)) ||
          !["base64", "quoted-printable", "7bit", "8bit", "binary"].includes(encoding)) {
        details[index].status = "unsupported";
        return;
      }
      const isPlain = encoding !== "base64" && encoding !== "quoted-printable";
      const maxPartBytes = pdf ? (isPlain ? maxPdfBytes : maxPdfTransferBytes) : (isPlain ? maxTextBytes : maxTransferBytes);
      if (node.size !== undefined && node.size > maxPartBytes) {
        details[index].status = "size_limit";
        return;
      }
      const key = node.part ?? "1";
      if (/^[1-9]\d*(?:\.[1-9]\d*){0,15}$/.test(key)) {
        parts.push({ key, index, size: node.size, encoding, pdf, ascii: !pdf && (charset === "us-ascii" || charset === "ascii") });
      }
      return;
    }
    for (const child of node.childNodes ?? []) inspect(child);
  }
  inspect(structure);
  return { count, details, parts };
}

function decodeTransfer(bytes: Buffer, encoding: string) {
  if (encoding === "base64") {
    const encoded = bytes.toString("latin1").replace(/[ \t\r\n]/g, "");
    const result = Buffer.from(encoded, "base64");
    return result.toString("base64") === encoded ? result : null;
  }
  if (encoding === "quoted-printable") {
    const encoded = bytes.toString("latin1");
    if (/=(?![0-9a-f]{2}|\r?\n)/i.test(encoded)) return null;
    return Buffer.from(encoded.replace(/=\r?\n|=([0-9a-f]{2})/gi, (_, hex) =>
      hex === undefined ? "" : String.fromCharCode(Number.parseInt(hex, 16))), "latin1");
  }
  return bytes;
}

export async function previewArchiveAttachments(
  attachments: ReturnType<typeof describeArchiveAttachments>,
  fetch: (parts: { key: string; maxLength: number }[]) => Promise<ReadonlyMap<string, Buffer> | undefined>,
  readPdf?: PdfReader,
): Promise<AttachmentDetails> {
  const { parts, details } = attachments;
  const unique = parts.filter(part => ["not_fetched", "fetch_failed"].includes(details[part.index].status) &&
    parts.filter(other => other.key === part.key).length === 1);
  const selected = [...unique.filter(part => !part.pdf).slice(0, maxArchivePreviews),
    ...(readPdf ? unique.filter(part => part.pdf).slice(0, 1) : [])];
  if (!selected.length) return details;
  const range = selected.map(part => ({
    key: part.key,
    maxLength: part.size === undefined ? (part.pdf ? maxPdfTransferBytes : maxTransferBytes) + 1
      : part.size + lineEndingBytes + 1,
  }));
  const fetched = await fetch(range).catch(() => undefined);
  const byIndex = new Map(selected.map(part => [part.index, part]));
  return Promise.all(details.map(async (detail, index) => {
    const part = byIndex.get(index);
    if (!part) return detail;
    const raw = fetched?.get(part.key);
    if (!Buffer.isBuffer(raw)) return { ...detail, status: "fetch_failed" };
    const extraLineEnding = part.size !== undefined && raw.length === part.size + lineEndingBytes &&
      raw.at(-2) === 13 && raw.at(-1) === 10;
    const encoded = extraLineEnding ? raw.subarray(0, -lineEndingBytes) : raw;
    if (encoded.length > (part.pdf ? maxPdfTransferBytes : maxTransferBytes)) return { ...detail, status: "size_limit" };
    if (part.size !== undefined && encoded.length !== part.size) return { ...detail, status: "fetch_failed" };
    const decoded = decodeTransfer(encoded, part.encoding);
    if (!decoded || (part.ascii && decoded.some(byte => byte > 127))) return { ...detail, status: "decode_failed" };
    if (part.pdf && readPdf) {
      if (decoded.length > maxPdfBytes) return { ...detail, status: "size_limit" };
      return { ...detail, ...await readPdf(decoded).catch(() => ({ status: "decode_failed" as const })) };
    }
    return textPreview(detail, decoded);
  }));
}

export function fetchArchiveAttachmentPreviews(
  client: Pick<ImapFlow, "fetchOne">, uid: number, manifest: ReturnType<typeof describeArchiveAttachments>,
  readPdf?: PdfReader,
) {
  return previewArchiveAttachments(manifest, async bodyParts => {
    const fetched = await client.fetchOne(String(uid), { uid: true, bodyParts }, { uid: true });
    return fetched && fetched.uid === uid ? fetched.bodyParts : undefined;
  }, readPdf);
}

export function storedAttachmentDetails(value: unknown) {
  const result = attachmentDetails.safeParse(value);
  return result.success ? result.data : [];
}
