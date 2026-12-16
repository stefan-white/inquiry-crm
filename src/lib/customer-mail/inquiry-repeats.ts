import { buyerExcerptLimits, digest } from "./classify";

export const repeatWindow = 7 * 86400000;

// A cut or redacted excerpt may have lost the part where two specifications differ.
export function completeBuyerText(text: string) {
  const lines = text.split("\n");
  if (text.length >= buyerExcerptLimits.length || lines.length >= buyerExcerptLimits.lines ||
      lines.some(line => line.length >= buyerExcerptLimits.lineLength) || /〔略〕|〔敏感信息已隐藏〕/.test(text)) return "";
  return text.trim().replace(/\s+/g, " ");
}

export function requestFingerprint(text: string) {
  const wording = completeBuyerText(text);
  return wording.replace(/\s/g, "").length >= 64 ? digest(wording) : "";
}

// The customer part of an AI title such as "示例国 DemoBuyer｜询价 12 台检测支架". Generic names never match.
export function aiCustomer(title?: string | null) {
  const name = title?.split("｜")[0]?.replace(/\s+/g, " ").trim().toLowerCase() ?? "";
  return name.length >= 4 && !/待核实|未知|unknown/.test(name) ? name : "";
}

export function collapseAiRepeats<
  T extends { peer: string; at: string; decidedBy?: string; kind: string; aiCustomer?: string;
    requestFingerprint?: string; originalSubject?: string },
>(items: T[], onRepeat?: (kept: T, repeat: T) => void) {
  type Group = { index: number; at: number; subject: string };
  const seen = new Map<string, Group[]>();
  const kept: T[] = [];
  const repeats: { group: Group; item: T }[] = [];
  for (const item of [...items].sort((left, right) => left.at.localeCompare(right.at))) {
    if (item.kind === "转发线索" || !item.requestFingerprint) {
      kept.push(item);
      continue;
    }
    const identities = [item.peer && "peer:" + item.peer, item.aiCustomer && "customer:" + item.aiCustomer];
    const keys = identities.filter(Boolean).map(identity => item.requestFingerprint + "/" + identity);
    const at = Date.parse(item.at);
    const subject = item.kind === "邮件询盘" ? (item.originalSubject || "").trim().replace(/\s+/g, " ") : "";
    if (item.decidedBy === "ai") {
      const matches = new Set(keys.flatMap(key => seen.get(key) || []).filter(group =>
        at - group.at < repeatWindow && (!subject || !group.subject || group.subject === subject)));
      if (matches.size === 1) {
        const [group] = matches;
        if (subject) group.subject = subject;
        const original = kept[group.index];
        const itemKey = "key" in item && typeof item.key === "string" ? item.key : null;
        const originalKey = "key" in original && typeof original.key === "string" ? original.key : null;
        let repeat = item;
        if (at === group.at && original.decidedBy === "ai" && itemKey !== null &&
            (originalKey === null || itemKey < originalKey)) {
          kept[group.index] = item;
          repeat = original;
        }
        if (onRepeat) repeats.push({ group, item: repeat });
        continue;
      }
    }
    const group = { index: kept.length, at, subject };
    for (const key of keys) {
      const groups = seen.get(key) || [];
      groups.push(group);
      seen.set(key, groups);
    }
    kept.push(item);
  }
  for (const { group, item } of repeats) onRepeat?.(kept[group.index], item);
  return kept;
}
