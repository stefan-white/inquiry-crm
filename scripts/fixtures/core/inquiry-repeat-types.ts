import { collapseAiRepeats } from "../../../src/lib/customer-mail/inquiry-repeats";

const base = { peer: "fixture@example.invalid", at: "2026-12-01T00:00:00.000Z", kind: "邮件询盘" };
const numeric: { key: number }[] = collapseAiRepeats([{ ...base, key: 1 }]);
const objectKey: { key: { source: string } }[] = collapseAiRepeats([{ ...base, key: { source: "legacy" } }]);
const absent: typeof base[] = collapseAiRepeats([base]);
void [numeric, objectKey, absent];
