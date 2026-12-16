import { imapTarget } from "./target";
import { logSyncMetrics } from "@/lib/safe-log";
import { ImapFlow } from "imapflow";
import { type AddressObject, simpleParser } from "mailparser";
import { createHash } from "node:crypto";
import { describeFetchedAttachments, type AttachmentDetails } from "./attachment-details";

interface ImapConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
}

interface ParsedMessage {
  uid: number;
  isRead?: number;
  messageId: string;
  fromAddress: string;
  fromName: string;
  toAddress: { address: string; name: string }[];
  ccAddress: { address: string; name: string }[];
  subject: string;
  textContent: string;
  htmlContent: string;
  receivedAt: Date;
  deliveryAt?: Date | null;
  dateHeader?: string | null;
  attachmentCount?: number | null;
  attachmentDetails?: AttachmentDetails;
  isThreadReply?: boolean;
  inReplyTo?: string;
}

// References can name a whole conversation. Only a single direct parent proves a reply.
export function directReplyId(parsed?: string, envelope?: string) {
  const value = (parsed || envelope || "").trim();
  if (value.length > 512 || !/^<[^<>\s]+@[^<>\s]+>$/.test(value)) return undefined;
  if (envelope?.trim() && value !== envelope.trim()) return undefined;
  return value;
}

interface MailFetchResult {
  uidValidity: bigint;
  mode: "initial" | "incremental";
  fetchedCount: number;
  maxSeenUid: number;
  totalInMailbox: number;
  processedCount: number;
  messages: ParsedMessage[];
}

interface MailFetchProgress {
  uidValidity: bigint;
  mode: "initial" | "incremental";
  totalInMailbox: number;
  processedCount: number;
  fetchedCount: number;
  maxSeenUid: number;
}

interface FetchMessagesOptions {
  fullSync?: boolean;
  savedUidValidity?: bigint | null;
  incrementalOnly?: boolean;
  initialSince?: Date;
  batchSize?: number;
  onBatch?: (messages: ParsedMessage[], progress: MailFetchProgress) => Promise<void> | void;
}

const CONNECT_TIMEOUT_MS = 15_000;

const INCREMENTAL_FETCH_TIMEOUT_MS = 120_000;

const INCREMENTAL_UID_BATCH_SIZE = 50;

const INITIAL_BATCH_FETCH_TIMEOUT_MS = 120_000;

const INITIAL_FETCH_BATCH_SIZE = 10;

export function mailServerDate(value: unknown) {
  return value instanceof Date && Number.isFinite(+value) && value.getUTCFullYear() >= 1000 &&
    value.getUTCFullYear() <= 9999 ? value : null;
}

export function originalDateHeader(raw: string | Buffer) {
  const header = /^Date:[ \t]*([^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/im.exec(String(raw))?.[1];
  return header?.replace(/\r?\n[ \t]+/g, " ").trim().slice(0, 255) || null;
}

const MESSAGE_PARSE_TIMEOUT_MS = 15_000;

const DATE_DRIFT_WARNING_MS = 24 * 60 * 60 * 1000;

function toErrorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "responseText" in error &&
    typeof error.responseText === "string" &&
    error.responseText
  ) {
    return error.responseText;
  }
  return "未知错误";
}

export async function createClient(config: ImapConfig): Promise<ImapFlow> {
  const client = new ImapFlow({
    ...(await imapTarget(config.host, config.port)),
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.password,
    },
    logger: false,
    emitLogs: false,
    socketTimeout: 120000,
  });
  // Transport errors also emit an EventEmitter error; close the socket and let pending IMAP calls reject.
  client.on("error", () => client.close());
  return client;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时（${ms / 1000}秒）`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export async function testConnection(config: ImapConfig): Promise<boolean> {
  const client = await createClient(config);
  try {
    await withTimeout(client.connect(), CONNECT_TIMEOUT_MS, "IMAP 连接");
    await client.logout();
    return true;
  } catch {
    throw new Error("IMAP 连接失败，请检查服务器地址、端口和账号密码");
  }
}

function extractAddresses(
  addressObj: AddressObject | AddressObject[] | undefined,
): { address: string; name: string }[] {
  if (!addressObj) return [];
  const obj = Array.isArray(addressObj) ? addressObj[0] : addressObj;
  if (!obj?.value) return [];
  return obj.value.map((v) => ({
    address: v.address || "",
    name: v.name || "",
  }));
}

export function resolveReceivedAt(params: {
  envelopeDate?: Date | null;
  parsedDate?: Date | null;
  uid: number;
  subject?: string | null;
}) {
  const { envelopeDate, parsedDate, uid } = params;
  const normalizedEnvelopeDate =
    envelopeDate instanceof Date && !Number.isNaN(envelopeDate.getTime()) ? envelopeDate : null;
  const normalizedParsedDate = parsedDate instanceof Date && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;

  if (normalizedEnvelopeDate && normalizedParsedDate) {
    const driftMs = Math.abs(normalizedEnvelopeDate.getTime() - normalizedParsedDate.getTime());
    if (driftMs > DATE_DRIFT_WARNING_MS) {
      logSyncMetrics("mail.date-drift", { uid, driftMs });
    }
  }

  return normalizedEnvelopeDate || normalizedParsedDate || new Date();
}

export async function fetchNewMessages(
  config: ImapConfig,
  sinceUid: number,
  options: FetchMessagesOptions = {},
): Promise<MailFetchResult> {
  const client = await createClient(config);
  const messages: ParsedMessage[] = [];
  const batchSize = Math.max(1, options.batchSize ?? INITIAL_FETCH_BATCH_SIZE);
  let fetchedCount = 0;
  let maxSeenUid = sinceUid;
  let totalInMailbox = 0;
  let processedCount = 0;
  let uidValidity: bigint;
  let mode: MailFetchResult["mode"] = "initial";

  try {
    await withTimeout(client.connect(), CONNECT_TIMEOUT_MS, "IMAP 连接");
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });

    try {
      const mailbox = client.mailbox;
      if (!mailbox || typeof mailbox.uidValidity !== "bigint" || mailbox.uidValidity <= BigInt(0))
        throw new Error("邮箱未提供有效的 UIDVALIDITY，未推进同步游标");
      uidValidity = mailbox.uidValidity;
      mode = !options.fullSync && options.savedUidValidity === uidValidity ? "incremental" : "initial";
      if (options.incrementalOnly && mode !== "incremental")
        throw new Error("邮箱游标需要重建，请先在 CRM 邮件管理中同步");
      maxSeenUid = mode === "incremental" ? sinceUid : 0;
      totalInMailbox = mailbox.exists;
      let currentBatch: ParsedMessage[] = [];

      const flushBatch = async () => {
        if (currentBatch.length === 0) return;

        const progress: MailFetchProgress = {
          uidValidity,
          mode,
          totalInMailbox,
          processedCount,
          fetchedCount,
          maxSeenUid,
        };

        if (options.onBatch) {
          await options.onBatch(currentBatch, progress);
        } else {
          messages.push(...currentBatch);
        }

        currentBatch = [];
      };

      const fetchRange = async (searchRange: string | number[], useUidRange = false) => {
        logSyncMetrics("mail.fetch-start", { sinceUid });
        for await (const msg of client.fetch(
          searchRange,
          {
            uid: true,
            source: true,
            envelope: true,
            internalDate: true,
            flags: true,
          },
          useUidRange ? { uid: true } : undefined,
        )) {
          if (msg.uid > maxSeenUid) {
            maxSeenUid = msg.uid;
          }
          processedCount++;
          if (mode === "incremental" && msg.uid <= sinceUid) {
            continue;
          }
          fetchedCount++;

          try {
            if (!msg.source) throw new Error("邮件原始内容缺失");
            const parsed = await withTimeout(
              simpleParser(msg.source as Buffer),
              MESSAGE_PARSE_TIMEOUT_MS,
              `邮件解析 UID ${msg.uid}`,
            );
            const from = extractAddresses(parsed.from);

            currentBatch.push({
              uid: msg.uid,
              isRead: msg.flags?.has("\\Seen") ? 1 : 0,
              messageId:
                parsed.messageId ||
                `generated-${createHash("sha256")
                  .update(
                    `${config.user}\0${mailbox && typeof mailbox !== "boolean" ? mailbox.uidValidity : ""}\0${msg.uid}`,
                  )
                  .digest("hex")}`,
              fromAddress: from[0]?.address || "",
              fromName: from[0]?.name || "",
              toAddress: extractAddresses(parsed.to),
              ccAddress: extractAddresses(parsed.cc),
              subject: parsed.subject || "(无主题)",
              textContent: parsed.text || "",
              htmlContent: parsed.html || "",
              deliveryAt: mailServerDate(msg.internalDate),
              dateHeader: originalDateHeader(parsed.headerLines.find(({ key }) => key === "date")?.line ?? ""),
              attachmentCount: parsed.attachments.length,
              attachmentDetails: describeFetchedAttachments(parsed.attachments),
              isThreadReply: !!parsed.inReplyTo?.trim() || !!parsed.references?.length || !!msg.envelope?.inReplyTo?.trim(),
              inReplyTo: directReplyId(parsed.inReplyTo, msg.envelope?.inReplyTo),
              receivedAt: resolveReceivedAt({
                envelopeDate: msg.envelope?.date,
                parsedDate: parsed.date,
                uid: msg.uid,
                subject: parsed.subject,
              }),
            });
          } catch {
            // Do not commit an account cursor beyond a message we could not parse.
            throw new Error(`邮件解析未完成 UID ${msg.uid}，保留原增量游标`);
          }
          // Persistence failures must fail the job, rather than skip a batch.
          if (currentBatch.length >= batchSize) await flushBatch();
        }
        logSyncMetrics("mail.fetch-end", { processed: processedCount, fetched: fetchedCount, maxSeenUid });
      };

      if (mode === "incremental") {
        const endUid = mailbox && typeof mailbox !== "boolean" ? mailbox.uidNext - 1 : sinceUid;
        // Give each bounded range its own timeout; backlog size must not make
        // an otherwise healthy incremental collection fail after 30 seconds.
        for (let startUid = sinceUid + 1; startUid <= endUid; startUid += INCREMENTAL_UID_BATCH_SIZE) {
          const range = `${startUid}:${Math.min(startUid + INCREMENTAL_UID_BATCH_SIZE - 1, endUid)}`;
          await withTimeout(fetchRange(range, true), INCREMENTAL_FETCH_TIMEOUT_MS, "邮件增量批次拉取");
          await flushBatch();
        }
      } else if (options.initialSince) {
        if (!Number.isSafeInteger(mailbox.uidNext) || mailbox.uidNext < 1)
          throw Error("邮箱未提供有效的新游标，稍后重试");
        const end = mailbox.uidNext - 1;
        const found = await withTimeout(
          client.search({ since: options.initialSince }, { uid: true }),
          INCREMENTAL_FETCH_TIMEOUT_MS,
          "查找近期来信",
        );
        if (found === false) throw new Error("无法建立近期邮件基线");
        const uids = found.filter((uid) => uid <= end).sort((a, b) => a - b);
        for (let i = 0; i < uids.length; i += batchSize) {
          await withTimeout(
            fetchRange(uids.slice(i, i + batchSize), true),
            INCREMENTAL_FETCH_TIMEOUT_MS,
            "拉取近期邮件",
          );
          await flushBatch();
        }
        maxSeenUid = end;
      } else {
        for (let startSeq = 1; startSeq <= totalInMailbox; startSeq += INITIAL_FETCH_BATCH_SIZE) {
          const endSeq = Math.min(startSeq + INITIAL_FETCH_BATCH_SIZE - 1, totalInMailbox);
          await withTimeout(
            fetchRange(`${startSeq}:${endSeq}`),
            INITIAL_BATCH_FETCH_TIMEOUT_MS,
            `邮件批次拉取 ${startSeq}-${endSeq}`,
          );
        }
      }

      await flushBatch();
    } finally {
      lock.release();
    }

    await client.logout();
  } catch (err) {
    try {
      await client.logout();
    } catch {
      /* ignore logout errors */
    }
    throw new Error(
      `拉取邮件失败: ${toErrorMessage(err)} (mode=${mode}, sinceUid=${sinceUid}, processed=${processedCount}, fetched=${fetchedCount}, maxSeenUid=${maxSeenUid}, total=${totalInMailbox})`,
    );
  }

  return {
    uidValidity,
    mode,
    fetchedCount,
    maxSeenUid,
    totalInMailbox,
    processedCount,
    messages,
  };
}
