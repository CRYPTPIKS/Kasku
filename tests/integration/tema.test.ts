/** Mode malam: pilihan tema disimpan per akun, anggota lain tidak ikut berubah. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import type { ServiceContext } from "@/server/context";
import { createSession, validateSessionToken } from "@/server/auth/session";
import { getThemePreference, setThemePreference } from "@/server/services/preferences";
import { resetDb, setupHousehold } from "./helpers";

let h: Awaited<ReturnType<typeof setupHousehold>>;
let istriCtx: ServiceContext;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  const istri = await prisma.user.create({ data: { email: "istri@contoh.test", name: "Sari", passwordHash: "x" } });
  await prisma.householdMember.create({ data: { householdId: h.household.id, userId: istri.id, role: "member" } });
  istriCtx = { householdId: h.household.id, userId: istri.id, role: "member", source: "web" };
});

describe("tema per akun", () => {
  it("default ikut sistem", async () => {
    expect(await getThemePreference(h.ctx)).toBe("system");
    expect(await getThemePreference(istriCtx)).toBe("system");
  });

  it("pemilik & istri bisa beda tema", async () => {
    await setThemePreference(h.ctx, "dark");
    await setThemePreference(istriCtx, "light");
    expect(await getThemePreference(h.ctx)).toBe("dark");
    expect(await getThemePreference(istriCtx)).toBe("light");
    await setThemePreference(h.ctx, "system");
    expect(await getThemePreference(h.ctx)).toBe("system");
    expect(await getThemePreference(istriCtx)).toBe("light");
  });

  it("nilai asing ditolak", async () => {
    await expect(setThemePreference(h.ctx, "ungu")).rejects.toThrow();
    expect(await getThemePreference(h.ctx)).toBe("system");
  });

  it("konteks tanpa akun (mis. sistem) tidak bisa atur tema", async () => {
    await expect(setThemePreference({ ...h.ctx, userId: null }, "dark")).rejects.toThrow(/login/);
  });

  it("tema ikut terbaca dari sesi login (dipakai layout)", async () => {
    await setThemePreference(h.ctx, "dark");
    const { token } = await createSession(h.user.id, {});
    const session = await validateSessionToken(token);
    expect(session?.user.themePreference).toBe("dark");
  });
});
