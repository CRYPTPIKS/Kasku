"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth/current";
import { formValues, runAction, type ActionState } from "@/server/action-result";
import {
  addSavingsEntry,
  createSavingsGoal,
  deleteSavingsEntry,
  deleteSavingsGoal,
  setSavingsGoalArchived,
  updateSavingsGoal,
} from "@/server/services/savings";
import { formatRupiah } from "@/lib/money";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : undefined);

function goalInput(fd: FormData) {
  return {
    name: str(fd, "name") ?? "",
    icon: str(fd, "icon"),
    targetAmount: str(fd, "targetAmount") ?? "",
    targetDate: str(fd, "targetDate"),
    shared: str(fd, "shared") ?? false,
  };
}

export async function createGoalAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    const g = await createSavingsGoal(ctx, goalInput(fd));
    return { ok: true, message: `Target "${g.name}" dibuat. Yuk mulai nabung!` };
  }, formValues(fd));
  if (!r.error) revalidatePath("/", "layout");
  return r;
}

export async function updateGoalAction(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await updateSavingsGoal(ctx, id, goalInput(fd));
    return { ok: true, message: "Target tersimpan." };
  });
  if (!r.error) revalidatePath("/", "layout");
  return r;
}

export async function addEntryAction(goalId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    const res = await addSavingsEntry(ctx, goalId, {
      kind: str(fd, "kind") === "withdraw" ? "withdraw" : "deposit",
      amount: str(fd, "amount") ?? "",
      note: str(fd, "note"),
    });
    const msg = res.justAchieved
      ? `🎉 Target "${res.goal.name}" tercapai! Terkumpul ${formatRupiah(res.saved)}.`
      : `Tercatat. Terkumpul sekarang ${formatRupiah(res.saved)}.`;
    return { ok: true, message: msg };
  });
  if (!r.error) revalidatePath("/", "layout");
  return r;
}

export async function archiveGoalAction(id: string, archived: boolean) {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await setSavingsGoalArchived(ctx, id, archived);
  });
  revalidatePath("/", "layout");
  return r;
}

export async function deleteGoalAction(id: string) {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await deleteSavingsGoal(ctx, id);
  });
  revalidatePath("/", "layout");
  return r;
}

export async function deleteEntryAction(id: string) {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await deleteSavingsEntry(ctx, id);
  });
  revalidatePath("/", "layout");
  return r;
}
