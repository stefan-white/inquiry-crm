import Link from "next/link";
import type { InquiryChannel } from "@/lib/customer-mail/inquiry-channel";
import styles from "./daily.module.css";

export default function InquiryChannels({ channel, counts, directHref, platformHref }: {
  channel: InquiryChannel;
  counts: Record<InquiryChannel, number>;
  directHref: string;
  platformHref: string;
}) {
  return (
    <nav aria-label="询盘来源" className={styles.channelSwitch}>
      <Link href={directHref} prefetch={false} scroll={false} aria-current={channel === "direct" ? "page" : undefined}>
        直接询盘 <b>{counts.direct.toLocaleString("zh-CN")}</b>
      </Link>
      <Link href={platformHref} prefetch={false} scroll={false} aria-current={channel === "platform" ? "page" : undefined}>
        平台询盘 <b>{counts.platform.toLocaleString("zh-CN")}</b>
      </Link>
    </nav>
  );
}
