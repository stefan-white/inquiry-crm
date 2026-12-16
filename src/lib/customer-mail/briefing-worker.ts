import { reportError } from "./briefing-health";
import { prisma } from "@/lib/prisma";
import { getTeamUserContext } from "@/lib/team-permissions";
import { buildBriefing, saveBriefing } from "./briefing";
import { readDailyInquiries } from "./daily";

let completedHour = "";
export async function archiveCurrentBriefings(now = new Date()) {
  const hour = now.toISOString().slice(0, 13);
  if (hour === completedHour) return;
  const users = await prisma.user.findMany({
    where: { status: 1, deletedAt: null, role: "user" },
    select: { id: true, username: true, email: true, role: true },
  });
  let failed = false;
  for (const user of users) {
    try {
      const ctx = await getTeamUserContext({
        ...user,
        userId: String(user.id),
      });
      if (!ctx) continue;
      const day = await readDailyInquiries(ctx, undefined, undefined, {
        now,
      });
      await saveBriefing(await buildBriefing(ctx, day));
    } catch (error) {
      reportError("hourly-read-or-save", error);
      failed = true;
    }
  }
  if (failed) throw Error("日报留档待重试");
  completedHour = hour;
}
