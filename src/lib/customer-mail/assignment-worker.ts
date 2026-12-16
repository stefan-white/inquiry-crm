import { modelConfig, modelFor, ModelHttpError } from "@/lib/ai-model";
import { companyNetwork } from "@/lib/company-network";
import { getTeamUserContext } from "@/lib/team-permissions";
import { readAssignment, saveAssignment, type AssignmentSource, type AssignmentRecord } from "./assignment-review";
import { pendingAssignmentOriginals } from "./first-contact";
import { assessMail } from "./mail-review";

export async function reviewOne(source: AssignmentSource, previous: AssignmentRecord | null,
  assess = assessMail, now = Date.now()) {
  const cached = previous?.key === source.key ? previous : null;
  if (cached?.result || (cached && cached.retryAt > now) || !source.body.trim()) return null;
  const attempts = (cached?.attempts ?? 0) + 1;
  const meta = { key: source.key, at: now, model: modelFor.mail_review, attempts };
  try {
    const result = await assess(source.subject, source.body, source.folder, source.receivedAt);
    return { ...meta, result, retryAt: 0 };
  } catch (error) {
    const retry = error instanceof ModelHttpError ? error.retryAfterMs : 0;
    const delay = Math.min(24 * 3600000, 5 * 60000 * 2 ** Math.min(attempts - 1, 9));
    return { ...meta, result: null, retryAt: now + Math.max(delay, retry) };
  }
}

async function operationsContext() {
  const userId = process.env.CRM_MORNING_USER_ID;
  if (!userId || !/^[1-9]\d*$/.test(userId)) return null;
  const actor = await getTeamUserContext({ userId, username: "", email: "", role: "user" });
  return actor?.isCompanyManager && actor.authRole === "user" ? actor : null;
}

// The collector runs a single pass at a time. Only assess current, actionable originals.
// Re-check authorization and content after model latency, before publishing any result.
export async function reviewAssignments(signal: AbortSignal, ids?: bigint[]) {
  const available = () => !signal.aborted && process.env.CRM_INQUIRY_AI === "on"
    && companyNetwork().available && !!modelConfig("mail_review");
  if (!available()) return;
  const actor = await operationsContext();
  if (!actor) return;
  const sources = await pendingAssignmentOriginals(actor, ids);
  const pending = [];
  for (const source of sources) {
    if (!source.body.trim()) continue;
    const previous = await readAssignment(source);
    if (previous?.result || (previous && previous.retryAt > Date.now())) continue;
    pending.push({ source, previous });
    if (pending.length >= 2) break;
  }
  if (!pending.length || !available()) return;
  const assessed = await Promise.all(pending.map(({ source, previous }) => reviewOne(source, previous)));
  const current = await operationsContext();
  if (!current || current.userId !== actor.userId) return;
  const fresh = await pendingAssignmentOriginals(current, pending.map(item => item.source.id));
  let completed = 0, failed = 0;
  for (const result of assessed) {
    if (!result) continue;
    const source = fresh.find(row => row.key === result.key);
    if (!source) continue;
    await saveAssignment(source, result);
    if (result.result) completed++;
    else failed++;
  }
  return { completed, failed };
}
