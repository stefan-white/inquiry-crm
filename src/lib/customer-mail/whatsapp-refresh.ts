import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { whatsAppReview } from "./whatsapp";
import { reviewStamp, WhatsAppConflict } from "./whatsapp-workflow";

export const reviewedUpdate = z.object({
  key: z.string().regex(/^WA-[a-f0-9]{28}$/), title: z.string().min(1).max(255),
  customerId: z.string().regex(/^[1-9]\d{0,18}$/).nullable(),
  baseStamp: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  firstAt: z.iso.datetime(), review: whatsAppReview,
}).strict();

export async function refreshReviewedWhatsApp(tx: Prisma.TransactionClient, actor: bigint, input: unknown) {
  const rows = z.array(reviewedUpdate).min(1).max(11).parse(input);
  if (new Set(rows.map(row => row.key)).size !== rows.length) throw new WhatsAppConflict("审核包包含重复线索键");
  await tx.user.findFirstOrThrow({ where: { id: actor, teamRole: { in: ["owner", "admin"] }, status: 1, deletedAt: null } });
  const result = { updated: 0, pending: 0, unchanged: 0 };
  for (const row of rows) {
    if (!row.review.phaseOne) throw new WhatsAppConflict("缺少本期审核数据");
    const exists = await tx.lead.findUnique({ where: { leadNo: row.key } });
    const remark = JSON.stringify(row.review);
    if (exists) {
      if (exists.userId !== actor || exists.sourceType !== "whatsapp" || exists.deletedAt ||
        (exists.customerId?.toString() ?? null) !== row.customerId) throw new WhatsAppConflict("现有客户关联已变化");
      if (exists.remark === remark) { result.unchanged++; continue; }
      if (!exists.remark || reviewStamp(exists.remark) !== row.baseStamp) throw new WhatsAppConflict("旧摘要已变化，请重新核对差异");
      const previous = whatsAppReview.parse(JSON.parse(exists.remark));
      if (previous.phaseOne && (JSON.stringify(previous.phaseOne.handoff) !== JSON.stringify(row.review.phaseOne.handoff) ||
        JSON.stringify(previous.phaseOne.progress) !== JSON.stringify(row.review.phaseOne.progress) ||
        previous.phaseOne.dueAt !== row.review.phaseOne.dueAt ||
        (previous.phaseOne.progress && (previous.phaseOne.status !== row.review.phaseOne.status || previous.phaseOne.next !== row.review.phaseOne.next))))
        throw new WhatsAppConflict("摘要更新不能覆盖人工接手或处理回执");
      if (previous.phaseOne && (row.review.phaseOne.checkedAt <= previous.phaseOne.checkedAt || row.review.phaseOne.revision !== previous.phaseOne.revision + 1))
        throw new WhatsAppConflict("摘要更新必须使用较新的核查时间和下一审核版本");
      if (JSON.stringify(row.review.phaseOne.previous) !== JSON.stringify({ note: previous.note, need: previous.need, next: previous.next }))
        throw new WhatsAppConflict("摘要对照与当前版本不一致");
      const updated = await tx.lead.updateMany({ where: { id: exists.id, remark: exists.remark, updatedAt: exists.updatedAt }, data: { remark } });
      if (updated.count !== 1) throw new WhatsAppConflict("摘要发生并发变化");
      if (exists.customerId) await tx.customerActivity.create({ data: { userId: actor, customerId: exists.customerId,
        activityType: "whatsapp_review", relatedType: "whatsapp_review", relatedId: exists.id,
        title: "WhatsApp 审核摘要更新", content: JSON.stringify({ previous: row.review.phaseOne.previous,
          current: { note: row.review.note, need: row.review.need, next: row.review.next },
          checkedAt: row.review.phaseOne.checkedAt, baseStamp: row.baseStamp }) } });
      result.updated++;
    } else {
      if (row.baseStamp || row.customerId) throw new WhatsAppConflict("新增记录只能进入待关联队列");
      await tx.lead.create({ data: { userId: actor, leadNo: row.key, sourceType: "whatsapp", title: row.title,
        createdAt: new Date(row.firstAt), remark, status: "open" } });
      result.pending++;
    }
  }
  return result;
}
