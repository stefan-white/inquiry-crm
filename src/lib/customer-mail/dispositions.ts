import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "../prisma";
import type { WorkItem } from "./followup-work";
import type { DispositionAction } from "./disposition-options";

export async function recordDisposition(
  ownerId: bigint,
  item: WorkItem,
  action: DispositionAction,
  note: string,
  revision: number,
) {
  if (
    !item.transfers ||
    ((action === "closed" || action === "qualified") && !note.trim())
  )
    throw new Error("请核对询盘并填写核验结果");
  if (
    (action === "missed" || action === "sent") &&
    item.transfers.some((p) => p.people.length)
  )
    throw new Error("已找到转发原件，请刷新查看");
  const inquiryHash = createHash("sha256").update(item.id).digest("hex");
  const data = { action, note: note.trim() };
  const conflict = () => new Error("处理记录已更新，请刷新后重试");
  if (revision) {
    const result = await prisma.followupDisposition.updateMany({
      where: { ownerId, inquiryHash, revision },
      data: { ...data, revision: { increment: 1 } },
    });
    if (!result.count) throw conflict();
  } else {
    try {
      await prisma.followupDisposition.create({
        data: {
          ...data,
          ownerId,
          inquiryHash,
          inquiryKey: item.id,
          inquiryDay: new Date(item.when + "T00:00:00Z"),
          revision: 1,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw conflict();
      throw error;
    }
  }
}
