import { createHash } from "node:crypto";
import { z } from "zod";

export const workflowId = z.string().regex(/^[1-9]\d{0,18}$/);
export const workStatus = z.enum(["our_reply", "customer_info", "verify_other", "resolved"]);
const note = z.string().trim().min(1).max(2000);
export const phaseOneReview = z.object({
  batch: z.literal("review-v1"),
  revision: z.number().int().positive(),
  checkedAt: z.iso.datetime(),
  sourceThrough: z.iso.datetime(),
  identity: note,
  scope: note,
  finding: note,
  next: note,
  status: workStatus,
  suggestedName: z.string().max(128),
  suggestedUserId: workflowId.nullable(),
  previous: z.object({ note: z.string(), need: z.string(), next: z.string() }),
  evidence: z.array(z.object({
    key: z.string().min(1).max(512), at: z.iso.datetime(),
    channel: z.enum(["WhatsApp", "邮件", "内部转交"]),
    label: z.string().max(255), text: z.string().max(12000),
  })).max(60),
  handoff: z.object({
    state: z.enum(["suggested", "requested", "accepted", "declined"]),
    targetId: workflowId.nullable(), requestedBy: workflowId.nullable(), requestedAt: z.iso.datetime().nullable(),
    respondedBy: workflowId.nullable(), respondedAt: z.iso.datetime().nullable(), note: z.string().max(2000),
  }),
  progress: z.object({ by: workflowId, at: z.iso.datetime(), note, proof: z.string().max(2000),
    contactAt: z.iso.datetime().nullable(), channel: z.enum(["WhatsApp", "邮件", "微信", "电话"]).nullable(),
  }).nullable(),
  dueAt: z.iso.datetime().nullable(),
});
export type PhaseOneReview = z.infer<typeof phaseOneReview>;
export const workflowCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), stamp: z.string(), targetId: workflowId,
    note, dueAt: z.iso.datetime().nullable() }).strict(),
  z.object({ action: z.literal("accept"), stamp: z.string(), note }).strict(),
  z.object({ action: z.literal("decline"), stamp: z.string(), note }).strict(),
  z.object({ action: z.literal("progress"), stamp: z.string(), status: workStatus, note,
    proof: z.string().trim().max(2000), contactAt: z.iso.datetime().nullable(),
    channel: z.enum(["WhatsApp", "邮件", "微信", "电话"]).nullable(), dueAt: z.iso.datetime().nullable() }).strict(),
  z.object({ action: z.literal("link"), stamp: z.string(), customerId: workflowId, note }).strict(),
]);
export type WorkflowCommand = z.infer<typeof workflowCommand>;
export class WhatsAppConflict extends Error {}
export function reviewStamp(remark: string) {
  return createHash("sha256").update(remark).digest("hex");
}
export function advanceWhatsApp(current: PhaseOneReview, command: Exclude<WorkflowCommand, { action: "link" }>,
  actor: { id: string; manager: boolean }, now = new Date()): PhaseOneReview {
  const result = structuredClone(current);
  const at = now.toISOString();
  if (command.action === "request") {
    if (!actor.manager) throw new WhatsAppConflict("只有运营管理员可以发起接手请求");
    if (current.handoff.state === "accepted") throw new WhatsAppConflict("已经接手，请先核对现有回执");
    if (command.dueAt && command.dueAt <= at) throw new WhatsAppConflict("请设置未来的处理期限");
    result.handoff = { state: "requested", targetId: command.targetId, requestedBy: actor.id,
      requestedAt: at, respondedBy: null, respondedAt: null, note: command.note };
    result.dueAt = command.dueAt;
  } else {
    if (current.handoff.targetId !== actor.id) throw new WhatsAppConflict("仅指定接手人本人可以回执");
    if (command.action === "accept" || command.action === "decline") {
      if (current.handoff.state !== "requested") throw new WhatsAppConflict("当前没有等待确认的接手请求");
      result.handoff = { ...current.handoff, state: command.action === "accept" ? "accepted" : "declined",
        respondedBy: actor.id, respondedAt: at, note: command.note };
    } else {
      if (current.handoff.state !== "accepted") throw new WhatsAppConflict("请先确认接手，再记录处理结果");
      if (command.status === "resolved" && !command.proof.trim()) throw new WhatsAppConflict("已处理必须填写交付或客户确认依据");
      if (!!command.contactAt !== !!command.channel || (command.contactAt && !command.proof.trim()))
        throw new WhatsAppConflict("实际联系需要渠道、发生时间和证据");
      if (command.contactAt && command.contactAt > at) throw new WhatsAppConflict("实际联系时间不能在未来");
      if (command.dueAt && command.dueAt <= at) throw new WhatsAppConflict("请设置未来的处理期限");
      result.status = command.status;
      result.next = command.note;
      result.dueAt = command.dueAt;
      result.progress = { by: actor.id, at, note: command.note, proof: command.proof,
        contactAt: command.contactAt, channel: command.channel };
    }
  }
  result.revision++;
  return phaseOneReview.parse(result);
}
