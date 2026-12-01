import { z } from "zod";
import { businessIdField } from "./account";
import { optionalId, optionalString } from "./common";

export const categoryInputSchema = z.object({
  name: z.string().trim().min(1, "Nama kategori wajib diisi").max(60),
  kind: z.enum(["income", "expense"], { message: "Pilih jenis kategori" }),
  parentId: optionalId,
  icon: optionalString(8),
  color: optionalString(20),
  businessId: businessIdField,
  // Pengeluaran di kategori ini otomatis ditandai belanja Dapur (bersama).
  dapur: z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean()).optional(),
  // Kategori pribadi pemilik: tidak kelihatan ke anggota lain.
  ownerOnly: z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean()).optional(),
  keywords: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .transform((v) =>
      (Array.isArray(v) ? v : (v ?? "").split(","))
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 50),
    ),
});
export type CategoryInput = z.input<typeof categoryInputSchema>;
