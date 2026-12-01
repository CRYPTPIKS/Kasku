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
