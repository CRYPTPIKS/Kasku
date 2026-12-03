import { describe, expect, it } from "vitest";
import { privacySections } from "@/lib/privacy";

describe("catatan privasi", () => {
  it("menyebut kontak admin kalau diisi, kalau tidak pakai teks umum", () => {
    const withContact = JSON.stringify(privacySections("@kasku_admin di Telegram"));
    expect(withContact).toContain("@kasku_admin di Telegram");
    expect(JSON.stringify(privacySections(null))).toContain("admin yang memberimu kode daftar");
  });

  it("tanpa AI cloud & tanpa janji akses pengelola server", () => {
    const all = privacySections().flatMap((s) => s.points).join(" ");
    expect(all).not.toContain("secara teknis bisa membuka database");
    expect(all).toContain("Tidak memakai AI cloud");
  });
});
