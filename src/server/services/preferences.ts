/** Preferensi tampilan per akun (bukan per rumah tangga): tiap anggota bisa beda. */
import { z } from "zod";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { AppError } from "../errors";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";

function userIdOf(ctx: ServiceContext): string {
  if (!ctx.userId) throw new AppError("Tema cuma bisa diatur dari akun yang sudah login.", "unauthorized");
  return ctx.userId;
}

const themeSchema = z.enum(THEME_PREFERENCES, { error: "Pilihan tema tidak dikenal." });

export async function getThemePreference(ctx: ServiceContext): Promise<ThemePreference> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userIdOf(ctx) }, select: { themePreference: true } });
  return user.themePreference;
}

/** Simpan tema untuk akun yang sedang login saja (ctx.userId), tidak menyentuh akun lain. */
export async function setThemePreference(ctx: ServiceContext, raw: unknown): Promise<ThemePreference> {
  const theme = themeSchema.parse(raw);
  const user = await prisma.user.update({ where: { id: userIdOf(ctx) }, data: { themePreference: theme }, select: { themePreference: true } });
  return user.themePreference;
}
