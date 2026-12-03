"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { retrainCategoryModel, setSmartCategoryEnabled } from "@/server/services/category-model";
import { updateNotificationSettings } from "@/server/services/notification-settings";
import { formValues } from "@/server/action-result";
import { requireUser } from "@/server/auth/current";
import { changePassword } from "@/server/auth/change-password";
import { SESSION_COOKIE } from "@/server/auth/session";
import { runAction, type ActionState } from "@/server/action-result";
import { createInvite, removeMember } from "@/server/services/family";
import { formatDateTime } from "@/lib/dates";
import { setThemePreference } from "@/server/services/preferences";
import { createTelegramLinkCode } from "@/server/services/telegram-link";
import { parseVisibility, setMyVisibility, VISIBILITY_LABELS } from "@/server/services/sharing";
import { revokeMyOtherSessions, revokeMySession } from "@/server/services/sessions";

export async function changePasswordAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user } = await requireUser();
  return runAction(async () => {
    const current = String(fd.get("current") ?? "");
    const next = String(fd.get("next") ?? "");
    if (next !== String(fd.get("confirm") ?? "")) return { error: "Konfirmasi kata sandi tidak sama." };
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    await changePassword(user.id, current, next, token);
    return { ok: true, message: "Kata sandi diperbarui. Sesi di perangkat lain sudah dikeluarkan." };
  });
}

export async function setSmartCategoryAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const enabled = fd.get("enabled") === "1";
  const res = await runAction(async () => {
    await setSmartCategoryEnabled(ctx, enabled);
    return { ok: true, message: enabled ? "Bot pintar dinyalakan." : "Bot pintar dimatikan. Bot kembali memakai kata kunci saja." };
  });
  revalidatePath("/pengaturan");
  return res;
}

export async function retrainCategoryModelAction(): Promise<ActionState> {
  const { ctx } = await requireUser();
  const res = await runAction(async () => {
    const r = await retrainCategoryModel(ctx);
    return { ok: true, message: `Model dilatih ulang dari ${r.examples.toLocaleString("id-ID")} contoh dalam ${r.trainMs} ms.` };
  });
  revalidatePath("/pengaturan");
  return res;
}

export async function updateNotificationSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const res = await runAction(async () => {
    await updateNotificationSettings(ctx, {
      dailySummaryEnabled: fd.get("dailySummaryEnabled") === "on",
      weeklySummaryEnabled: fd.get("weeklySummaryEnabled") === "on",
      spikeAlertEnabled: fd.get("spikeAlertEnabled") === "on",
      spikeThresholdPct: String(fd.get("spikeThresholdPct") ?? ""),
      spikeMinAmount: String(fd.get("spikeMinAmount") ?? "").replace(/[^\d]/g, ""),
    });
    return { ok: true, message: "Pengaturan ringkasan & peringatan disimpan." };
  }, formValues(fd));
  revalidatePath("/pengaturan");
  return res;
}

export async function createInviteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const res = await runAction(async () => {
    const inv = await createInvite(ctx, { label: String(fd.get("label") ?? ""), visibility: parseVisibility(String(fd.get("visibility") ?? "")) });
    return {
      ok: true,
      message: `Kode undangan untuk ${inv.label}: ${inv.code} — kirim kode ini ke bot Kasku dari Telegram-nya. Berlaku sampai ${formatDateTime(inv.expiresAt)}. Mode awal: ${VISIBILITY_LABELS[inv.visibility]}.`,
    };
  }, formValues(fd));
  revalidatePath("/pengaturan");
  return res;
}

export async function removeMemberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const res = await runAction(async () => {
    await removeMember(ctx, String(fd.get("userId") ?? ""));
    return { ok: true, message: "Anggota dikeluarkan. Akses dashboard & bot-nya dicabut." };
  });
  revalidatePath("/pengaturan");
  return res;
}

/** Mode malam: simpan pilihan tema untuk akun yang sedang login. */
export async function setThemeAction(theme: string): Promise<ActionState> {
  const { ctx } = await requireUser();
  const res = await runAction(async () => {
    await setThemePreference(ctx, theme);
    return { ok: true };
  });
  revalidatePath("/", "layout");
  return res;
}

/** Kode sambung Telegram untuk akun yang daftar dari web (atau mau nambah akun Telegram). */
export async function createTelegramLinkAction(): Promise<ActionState> {
  const { ctx } = await requireUser();
  return runAction(async () => {
    const link = await createTelegramLinkCode(ctx);
    const bot = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, "").trim();
    const where = bot ? `ke @${bot} (atau buka t.me/${bot}?start=${link.code})` : "ke bot Kasku";
    return { ok: true, message: `Kode sambung: ${link.code}. Kirim ${where} sebelum ${formatDateTime(link.expiresAt)}. Sekali pakai.` };
  });
}

/** Ganti mode privasi rekening pribadi SENDIRI (tertutup/bersama). */
export async function setMyVisibilityAction(visibility: string): Promise<ActionState> {
  const { ctx } = await requireUser();
  const res = await runAction(async () => {
    const r = await setMyVisibility(ctx, parseVisibility(visibility));
    return {
      ok: true,
      message:
        r.visibility === "transparent"
          ? "Mode privasimu sekarang bersama: anggota keluarga bisa lihat transaksi pribadimu (tanpa bisa mengubah)."
          : "Mode privasimu sekarang tertutup, berlaku saat ini juga.",
    };
  });
  revalidatePath("/pengaturan");
  revalidatePath("/", "layout");
  return res;
}

/** Keluarkan satu sesi login akun sendiri. */
export async function revokeSessionAction(id: string): Promise<ActionState> {
  const { ctx, sessionId } = await requireUser();
  const res = await runAction(async () => {
    await revokeMySession(ctx, id, sessionId);
    return { ok: true, message: "Perangkat itu sudah dikeluarkan." };
  });
  revalidatePath("/pengaturan");
  return res;
}

/** Keluar dari semua perangkat lain (sesi ini tetap login). */
export async function revokeOtherSessionsAction(): Promise<ActionState> {
  const { ctx, sessionId } = await requireUser();
  const res = await runAction(async () => {
    const n = await revokeMyOtherSessions(ctx, sessionId);
    return { ok: true, message: n ? `${n} perangkat lain dikeluarkan.` : "Nggak ada perangkat lain yang login." };
  });
  revalidatePath("/pengaturan");
  return res;
}
