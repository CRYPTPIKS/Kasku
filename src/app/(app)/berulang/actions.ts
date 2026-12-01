"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth/current";
import { formValues, runAction, type ActionState } from "@/server/action-result";
import { createRecurringRule, deleteRecurringRule, setRecurringActive, updateRecurringAmount } from "@/server/services/recurring";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : undefined);

export async function createRecurringAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const frequency = (str(fd, "frequency") ?? "monthly") as "weekly" | "monthly" | "yearly";
  const r = await runAction(async () => {
    const rule = await createRecurringRule(ctx, {
      name: str(fd, "name") ?? "",
      type: (str(fd, "type") ?? "expense") as "expense",
      amount: str(fd, "amount") ?? "",
      categoryId: str(fd, "categoryId"),
      fromAccountId: str(fd, "fromAccountId"),
      toAccountId: str(fd, "toAccountId"),
      debtId: str(fd, "debtId"),
      frequency,
      day: (frequency === "weekly" ? str(fd, "weekday") : str(fd, "day")) ?? "",
      month: str(fd, "month"),
      startDate: str(fd, "startDate"),
      count: str(fd, "count"),
    });
    return { ok: true, message: `"${rule.name}" tersimpan.` };
  }, formValues(fd));
  if (!r.error) revalidatePath("/berulang");
  return r;
}

export async function toggleRecurringAction(id: string, active: boolean) {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await setRecurringActive(ctx, id, active);
  });
  revalidatePath("/berulang");
  return r;
}

export async function deleteRecurringAction(id: string) {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await deleteRecurringRule(ctx, id);
  });
  revalidatePath("/berulang");
  return r;
}

export async function updateRecurringAmountAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const r = await runAction(async () => {
    await updateRecurringAmount(ctx, str(fd, "id") ?? "", str(fd, "amount") ?? "");
    return { ok: true, message: "Nominal diperbarui." };
  });
  if (!r.error) revalidatePath("/berulang");
  return r;
}
