import type { DatabaseSync } from "node:sqlite";
import { atomic, setSetting, setting } from "./store";

const day = 86_400_000;
const checkpoint = "projection-clock-v1";

// rankFirst uses floor(age in days). Business inactivity uses a strict >90-day comparison.
const transitions = [
  -day,
  15 * day,
  31 * day,
  90 * day + 1,
  91 * day,
  181 * day,
  366 * day,
  731 * day,
];

export function refreshProjectionClock(db: DatabaseSync, now: number) {
  const previous = Number(setting(db, checkpoint));
  if (previous === now) return 0;

  return atomic(db, () => {
    const dirty = db.prepare(
      "UPDATE work SET status='pending',due=0,error='' WHERE bucket=? AND status='completed'",
    );
    // A group without intake has no time-dependent business signals. A cached site,
    // however, can regroup contacts in any dossier, including one without an inquiry.
    const businessTimes = db.prepare(
      "SELECT MIN(updated) first,MAX(updated) last FROM dossiers WHERE bucket=? AND state<>'context_only'",
    );
    const siteTimes = db.prepare(
      "SELECT MIN(updated) first,MAX(updated) last FROM dossiers WHERE bucket=?",
    );
    const buckets = new Set<string>();
    let crossed = false;
    function scan(from: number, until: number) {
      const forward = from < until;
      if (from === until) return;
      const low = Math.min(from, until),
        high = Math.max(from, until);
      // For one bucket, the latest crossed cutoff suffices when moving forward.
      // On a clock correction use the earliest cutoff that the new clock precedes.
      const evidence =
        db.prepare(`SELECT bucket,${forward ? "MAX" : "MIN"}(at) AS at FROM evidence
        WHERE at>? AND at<=? GROUP BY bucket`);
      function consider(bucket: string, cutoff: number, site: boolean) {
        crossed = true;
        if (buckets.has(bucket)) return;
        const times = (site ? siteTimes : businessTimes).get(bucket);
        const projected = times?.[forward ? "first" : "last"];
        if (typeof projected !== "string") return;
        const when = Date.parse(projected);
        if (forward ? when < cutoff : when >= cutoff) buckets.add(bucket);
      }
      for (const offset of transitions) {
        const start = new Date(low - offset).toISOString(),
          end = new Date(high - offset).toISOString();
        for (const row of evidence.all(start, end)) {
          consider(
            String(row.bucket),
            Date.parse(String(row.at)) + offset,
            false,
          );
        }
      }
      if (
        db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sites'",
          )
          .get()
      ) {
        const sites =
          db.prepare(`SELECT domain,checked,due FROM sites WHERE status='found' AND entity IS NOT NULL
          AND ((checked>? AND checked<=?) OR (due>? AND due<=?))`);
        for (const row of sites.all(low, high, low, high)) {
          for (const boundary of [Number(row.checked), Number(row.due)]) {
            if (boundary > low && boundary <= high)
              consider(String(row.domain), boundary, true);
          }
        }
      }
    }
    if (previous) {
      scan(previous, now);
    } else {
      // An upgraded snapshot can contain dossiers projected on several different days.
      const times = db
        .prepare("SELECT MIN(updated) first,MAX(updated) last FROM dossiers")
        .get();
      const oldest = Date.parse(String(times?.first)),
        newest = Date.parse(String(times?.last));
      if (oldest < now) scan(oldest, now);
      if (newest > now) scan(newest, now);
    }
    let marked = 0;
    for (const bucket of buckets) marked += Number(dirty.run(bucket).changes);
    // Polling an idle collector should not append a WAL transaction every 30 seconds.
    if (
      !previous ||
      crossed ||
      now < previous ||
      now - previous >= 6 * 3_600_000
    )
      setSetting(db, checkpoint, String(now));
    return marked;
  });
}
