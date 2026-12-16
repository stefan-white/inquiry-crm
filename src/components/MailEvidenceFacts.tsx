import { formatMailTime } from "@/lib/customer-mail/original-navigation";
import { isPdfAttachment, storedAttachmentDetails, type AttachmentDetails } from "@/lib/imap/attachment-details";

const status: Record<AttachmentDetails[number]["status"], string> = {
  not_fetched: "已识别文件，未取回文件内容",
  unsupported: "暂不支持该格式的文字提取",
  size_limit: "超出文字预览大小限制",
  fetch_failed: "未能完整取回文件内容",
  decode_failed: "文字提取失败",
  no_text: "预览范围内未提取到文字",
  protected: "PDF 受密码保护",
  preview: "文字预览可查看",
};

export default function MailEvidenceFacts({ mailboxAt, dateHeader, attachmentCount, attachmentDetails }: {
  mailboxAt: Date | string | null;
  dateHeader: string | null;
  attachmentCount: number | null;
  attachmentDetails: unknown;
}) {
  const details = storedAttachmentDetails(attachmentDetails);
  return (
    <dl className="my-3 space-y-1 text-sm">
      <div><dt className="inline font-medium">服务器文件夹记录时间　</dt>
        <dd className="inline">{mailboxAt ? `${formatMailTime(mailboxAt)} 北京时间` : "未留存"}</dd></div>
      <div><dt className="inline font-medium">原始 Date 邮件头　</dt>
        <dd className="inline break-all">{dateHeader ?? "未留存"}</dd></div>
      <div><dt className="inline font-medium">附件　</dt>
        <dd className="inline">{attachmentCount === null ? "未留存附件信息，请在原邮箱核对"
          : attachmentCount === 0 ? "采集时未识别到附件" : `采集时识别到 ${attachmentCount} 项，请在原邮箱查看文件`}</dd></div>
      {details.length > 0 && <div>
        <dt className="sr-only">附件处理明细</dt>
        <dd><ol className="space-y-1 pl-4">
          {details.map((entry, index) => <li key={index} className="break-all">
            {entry.status === "preview" && entry.preview !== undefined ? <details>
              <summary className="cursor-pointer">{entry.name || `附件 ${index + 1}`} · {isPdfAttachment(entry) ? "PDF 前 6 页文字预览" : status[entry.status]}</summary>
              <pre className="my-2 max-h-52 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2">{entry.preview || "文件无可预览文字"}</pre>
            </details> : <p>{entry.name || `附件 ${index + 1}`} · {status[entry.status]}</p>}
          </li>)}
        </ol>
        {attachmentCount !== null && attachmentCount > details.length && <p>其余 {attachmentCount - details.length} 项可在原邮箱核对。</p>}</dd>
      </div>}
    </dl>
  );
}
