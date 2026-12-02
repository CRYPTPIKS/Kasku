import type { User as TelegramUser } from "grammy/types";
import { prisma } from "../db";
import type { ServiceContext } from "../context";

/**
 * Petakan pengguna Telegram (yang sudah lolos whitelist) ke akun dashboard.
 * ID baru yang lolos whitelist otomatis ditautkan ke pemilik instalasi (admin server).
 * Peserta yang daftar pakai kode KSD-/KSK- sudah punya identitas sejak bergabung.
 */
export async function resolveIdentity(
  from: TelegramUser,
  chatId: number | undefined,
): Promise<{ svc: ServiceContext; telegramUserId: bigint; disabled: boolean } | null> {
  const telegramUserId = BigInt(from.id);
  let identity = await prisma.telegramIdentity.findUnique({ where: { telegramUserId } });
  if (!identity) {
    // ID di whitelist = pemilik instalasi. Tautkan ke admin server (atau pemilik keluarga
    // PERTAMA), jangan pernah ke keluarga peserta yang daftar belakangan.
    const owner =
      (await prisma.householdMember.findFirst({ where: { role: "owner", user: { isPlatformAdmin: true, isActive: true } }, orderBy: { createdAt: "asc" } })) ??
      (await prisma.householdMember.findFirst({ where: { role: "owner" }, orderBy: [{ household: { createdAt: "asc" } }, { createdAt: "asc" }] }));
    if (!owner) return null;
    identity = await prisma.telegramIdentity.create({
      data: {
        userId: owner.userId,
        telegramUserId,
        username: from.username ?? null,
        firstName: from.first_name ?? null,
        chatId: chatId !== undefined ? BigInt(chatId) : null,
      },
    });
  } else if (chatId !== undefined && identity.chatId !== BigInt(chatId)) {
    identity = await prisma.telegramIdentity.update({ where: { id: identity.id }, data: { chatId: BigInt(chatId) } });
  }
  const membership = await prisma.householdMember.findFirst({
    where: { userId: identity.userId },
    orderBy: { createdAt: "asc" },
    include: { household: { select: { disabledAt: true } } },
  });
  if (!membership) return null;
  return {
    telegramUserId,
    disabled: Boolean(membership.household.disabledAt),
    svc: { householdId: membership.householdId, userId: identity.userId, role: membership.role, source: "telegram" },
  };
}
