"use server";

import { revalidatePath } from "next/cache";
import { formatDateTime } from "@/lib/dates";
import { formValues, runAction, type ActionState } from "@/server/action-result";
import { requirePlatformAdminUser } from "@/server/auth/current";
import { setHouseholdDisabled } from "@/server/services/admin";
import { adminRevokeSession } from "@/server/services/sessions";
import { createSignupCode, revokeSignupCode } from "@/server/services/signup";

export async function createSignupCodeAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requirePlatformAdminUser();
  const res = await runAction(async () => {
    const c = await createSignupCode(ctx, {
      label: String(fd.get("label") ?? ""),
      maxUses: Number(fd.get("maxUses") ?? 1),
      ttlDays: Number(fd.get("ttlDays") ?? 14),
      noExpiry: fd.get("noExpiry") === "on",
    });
    return {
      ok: true,
      message: `Kode daftar: ${c.code} — untuk ${c.maxUses} keluarga, ${c.expiresAt ? `berlaku sampai ${formatDateTime(c.expiresAt)}` : "tanpa batas waktu (aktif sampai dicabut)"}. Catat sekarang, kode ini nggak bisa ditampilkan lagi.`,
    };
  }, formValues(fd));
  revalidatePath("/admin");
  return res;
}

export async function revokeSignupCodeAction(id: string): Promise<ActionState> {
  const { ctx } = await requirePlatformAdminUser();
  const res = await runAction(() => revokeSignupCode(ctx, id));
  revalidatePath("/admin");
  return res;
}

export async function setHouseholdDisabledAction(id: string, disabled: boolean): Promise<ActionState> {
  const { ctx } = await requirePlatformAdminUser();
  const res = await runAction(() => setHouseholdDisabled(ctx, id, disabled));
  revalidatePath("/admin");
  return res;
}

/** Keluarkan sesi akun mana pun (khusus admin server, dicek lagi di service). */
export async function adminRevokeSessionAction(id: string): Promise<ActionState> {
  const { ctx, sessionId } = await requirePlatformAdminUser();
  const res = await runAction(async () => {
    await adminRevokeSession(ctx, id, sessionId);
    return { ok: true, message: "Sesi dikeluarkan." };
  });
  revalidatePath("/admin");
  return res;
}
