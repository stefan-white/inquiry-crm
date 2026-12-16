import Link from "next/link";
import type { ReactNode } from "react";

export default function SourceReturnLink({ href, className, children }: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  if (href.includes("#")) return <a href={href} className={className}>{children}</a>;
  return <Link href={href} className={className}>{children}</Link>;
}
