import { ArrowLeftOutlined } from "@/app/dashboard/WorkspaceIcons";
import SourceReturnLink from "./SourceReturnLink";
import styles from "./MailReader.module.css";

export default function MailReturn({ href, label }: { href: string; label: string }) {
  return <SourceReturnLink href={href} className={styles.back}>
    <ArrowLeftOutlined aria-hidden />{label}
  </SourceReturnLink>;
}
