import Link from "next/link";

interface BrandMarkProps {
  compact?: boolean;
  href?: string;
  subtitle?: string;
}

export default function BrandMark({
  compact = false,
  href,
  subtitle = "Inquiry CRM",
}: BrandMarkProps) {
  const content = (
    <div
      className={`flex items-center ${compact ? "gap-2.5 sm:gap-3" : "gap-3 sm:gap-4"}`}
    >
      <span className="text-xl font-bold tracking-tight text-[var(--crm-primary)]">
        Inquiry CRM
      </span>
      {!compact ? (
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-[0.32em] text-[var(--crm-accent)]">
            INQUIRY · FOLLOW UP
          </div>
          <div className="text-sm text-[var(--crm-muted)]">{subtitle}</div>
        </div>
      ) : null}
    </div>
  );

  if (!href) return content;

  return (
    <Link href={href} className="inline-flex min-w-0">
      {content}
    </Link>
  );
}
