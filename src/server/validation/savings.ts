import { z } from "zod";
import { dateTimeSchema, optionalString, positiveAmount } from "./common";

const optionalDate = z
  .union([z.date(), z.string()])
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (v === undefined || v === null || v === "") return null;
    const parsed = dateTimeSchema.safeParse(v);
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: "Tanggal tidak valid" });
      return z.NEVER;
    }
    return parsed.data;
  });

export const savingsGoalInputSchema = z.object({
  name: z.string().trim().min(1, "Isi nama target").max(60, "Nama maksimal 60 karakter"),
  icon: optionalString(8),
  targetAmount: positiveAmount,
  targetDate: optionalDate,
  shared: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === "on" || v === "true" || v === "1"),
});
export type SavingsGoalInput = z.input<typeof savingsGoalInputSchema>;

export const savingsEntryInputSchema = z.object({
  kind: z.enum(["deposit", "withdraw"]),
  amount: positiveAmount,
  note: optionalString(200),
  occurredAt: optionalDate,
});
export type SavingsEntryInput = z.input<typeof savingsEntryInputSchema>;
