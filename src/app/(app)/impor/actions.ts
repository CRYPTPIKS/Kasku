"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth/current";
import { runAction, type ActionState } from "@/server/action-result";
import { AppError } from "@/server/errors";
import { readStatement } from "@/server/import/read-statement";
import { commitImportBatch, createImportBatch, deleteImportBatch, type RowEdit, type RowType } from "@/server/services/bank-import";

export async function uploadStatementsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  let batchId = "";
  const r = await runAction(async () => {
    const inputs = [];
    for (const n of [1, 2]) {
      const file = fd.get(`file${n}`);
      if (!(file instanceof File) || file.size === 0) continue;
      const statement = await readStatement(new Uint8Array(await file.arrayBuffer()), file.name);
      const acc = fd.get(`account${n}`);
      inputs.push({ statement, filename: file.name, accountId: typeof acc === "string" && acc ? acc : null });
    }
    if (!inputs.length) throw new AppError("Pilih file mutasi dulu.");
    batchId = (await createImportBatch(ctx, inputs)).id;
  });
  if (r.error) return r;
  redirect(`/impor/${batchId}`);
}

export async function commitImportAction(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const edits = new Map<number, RowEdit>();
  const rows = String(fd.get("rows") ?? "")
    .split(",")
    .filter(Boolean)
    .map(Number);
  for (const i of rows) {
    const s = (k: string) => {
      const v = fd.get(`${k}_${i}`);
      return typeof v === "string" ? v : undefined;
    };
    edits.set(i, {
      include: fd.get(`inc_${i}`) === "on",
      type: s("type") as RowType | undefined,
      categoryId: s("cat") === undefined ? undefined : s("cat") || null,
      otherAccountId: s("other") || null,
      description: s("desc"),
    });
  }
  const result: { created: number; skipped: number; errors: string[] } = { created: 0, skipped: 0, errors: [] };
  const r = await runAction(async () => {
    Object.assign(result, await commitImportBatch(ctx, id, edits));
  });
  if (r.error) return r;
  const { created, skipped, errors } = result;
  revalidatePath("/", "layout");
  if (errors.length) return { error: `${created} tersimpan, ${errors.length} gagal: ${errors.slice(0, 3).join("; ")}` };
  redirect(`/transaksi?impor=${created}${skipped ? `&lewati=${skipped}` : ""}`);
}

export async function cancelImportAction(id: string) {
  const { ctx } = await requireUser();
  await deleteImportBatch(ctx, id);
  redirect("/impor");
}
