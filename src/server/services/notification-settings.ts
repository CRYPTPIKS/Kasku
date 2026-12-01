/** Saklar ringkasan otomatis & ambang peringatan lonjakan (per rumah tangga). */
import { z } from "zod";
import { prisma } from "../db";
import { AppError } from "../errors";
import { canWrite, type ServiceContext } from "../context";
import { requireOwner } from "../access";
import { writeAudit } from "../audit";

export const notificationSettingsSchema = z.object({
  dailySummaryEnabled: z.boolean(),
  weeklySummaryEnabled: z.boolean(),
  spikeAlertEnabled: z.boolean(),
  spikeThresholdPct: z.coerce.number().int("Ambang persen harus bilangan bulat").min(5, "Ambang minimal 5%").max(500, "Ambang maksimal 500%"),
  spikeMinAmount: z.coerce.number().int("Nominal minimal harus bilangan bulat").min(0, "Nominal minimal tidak boleh negatif").max(100_000_000, "Nominal minimal maksimal Rp100 juta"),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

const SELECT = { dailySummaryEnabled: true, weeklySummaryEnabled: true, spikeAlertEnabled: true, spikeThresholdPct: true, spikeMinAmount: true } as const;

export async function getNotificationSettings(ctx: ServiceContext): Promise<NotificationSettings> {
  requireOwner(ctx);
  return prisma.household.findUniqueOrThrow({ where: { id: ctx.householdId }, select: SELECT });
}

export async function updateNotificationSettings(ctx: ServiceContext, raw: unknown): Promise<NotificationSettings> {
  requireOwner(ctx);
  if (!canWrite(ctx)) throw new AppError("Anda tidak punya akses mengubah pengaturan.", "forbidden");
  const input = notificationSettingsSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const before = await tx.household.findUniqueOrThrow({ where: { id: ctx.householdId }, select: SELECT });
    const after = await tx.household.update({ where: { id: ctx.householdId }, data: input, select: SELECT });
    await writeAudit(tx, ctx, { entityType: "Household", entityId: ctx.householdId, action: "update", before, after });
    return after;
  });
}
