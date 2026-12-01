import { describe, expect, it } from "vitest";
import { baselineWindows, parseAnalysisPeriod, resolveAnalysisPeriod } from "@/lib/analysis-period";
import { detectQuestion } from "@/lib/parsing/question";
import { buildNotes } from "@/server/services/analysis";

// Kamis, 3 Des 2026 10.00 WIB
const now = new Date("2026-12-03T03:00:00Z");
const iso = (d: Date) => d.toISOString();

describe("parseAnalysisPeriod", () => {
  it("kenali periode", () => {
    expect(parseAnalysisPeriod("analisa", now)).toEqual({ kind: "month" });
    expect(parseAnalysisPeriod("analisa minggu lalu", now)).toEqual({ kind: "last_week" });
    expect(parseAnalysisPeriod("evaluasi minggu ini", now)).toEqual({ kind: "week" });
    expect(parseAnalysisPeriod("analisa bulan lalu", now)).toEqual({ kind: "last_month" });
    expect(parseAnalysisPeriod("analisa oktober", now)).toEqual({ kind: "named_month", year: 2026, month: 10 });
    expect(parseAnalysisPeriod("analisa oktober 2025", now)).toEqual({ kind: "named_month", year: 2025, month: 10 });
    expect(parseAnalysisPeriod("analisa desember", now)).toEqual({ kind: "month" });
    expect(parseAnalysisPeriod("analisa 3 bulan terakhir", now)).toEqual({ kind: "last_n_months", n: 3 });
    expect(parseAnalysisPeriod("analisa 20 bulan terakhir", now)).toEqual({ kind: "last_n_months", n: 12 });
  });

  it("bulan di depan tanpa tahun = tahun lalu", () => {
    expect(parseAnalysisPeriod("analisa oktober", new Date("2026-03-10T03:00:00Z"))).toEqual({ kind: "named_month", year: 2025, month: 10 });
  });

  it("dikenali bot sebagai pertanyaan, tahun tidak dianggap nominal", () => {
    const ctx = { accounts: [], categories: [] };
    expect(detectQuestion("analisa bulan lalu", ctx)).toMatchObject({ kind: "analysis", period: { kind: "last_month" } });
    expect(detectQuestion("Analisis oktober 2025 dong", ctx)).toMatchObject({ kind: "analysis", period: { kind: "named_month", year: 2025 } });
  });
});

describe("resolveAnalysisPeriod", () => {
  it("bulan berjalan dibanding hari yang sama bulan lalu", () => {
    const r = resolveAnalysisPeriod({ kind: "month" }, now);
    expect(r.days).toBe(3);
    expect(r.running).toBe(true);
    expect(iso(r.start)).toBe("2026-11-30T17:00:00.000Z");
    expect(iso(r.end)).toBe("2026-12-03T17:00:00.000Z");
    expect(iso(r.prevStart)).toBe("2026-10-31T17:00:00.000Z");
    expect(iso(r.prevEnd)).toBe("2026-11-03T17:00:00.000Z");
  });

  it("minggu ini dari Senin sampai hari ini", () => {
    const r = resolveAnalysisPeriod({ kind: "week" }, now);
    expect(r.days).toBe(4);
    expect(iso(r.start)).toBe("2026-11-29T17:00:00.000Z");
    expect(iso(r.prevEnd)).toBe("2026-11-26T17:00:00.000Z");
  });

  it("N bulan terakhir = bulan penuh sebelum bulan ini", () => {
    const r = resolveAnalysisPeriod({ kind: "last_n_months", n: 3 }, now);
    expect(iso(r.start)).toBe("2026-08-31T17:00:00.000Z");
    expect(iso(r.end)).toBe("2026-11-30T17:00:00.000Z");
    expect(iso(r.prevStart)).toBe("2026-05-31T17:00:00.000Z");
    expect(r.running).toBe(false);
  });

  it("pembanding biasanya: 3 bulan sebelumnya, dipotong hari berjalan", () => {
    const w = baselineWindows(resolveAnalysisPeriod({ kind: "month" }, now));
    expect(w.map((x) => [iso(x.start), iso(x.end)])).toEqual([
      ["2026-10-31T17:00:00.000Z", "2026-11-03T17:00:00.000Z"],
      ["2026-09-30T17:00:00.000Z", "2026-10-03T17:00:00.000Z"],
      ["2026-08-31T17:00:00.000Z", "2026-09-03T17:00:00.000Z"],
    ]);
  });
});

describe("buildNotes", () => {
  const fmt = (n: number) => `Rp${n}`;
  const base = { categories: [], biggest: [], fmt };
  it("maksimal 2, urut prioritas", () => {
    const notes = buildNotes({
      ...base,
      income: 0,
      expense: 1000,
      budget: { name: "Makan", ratio: 0.8, elapsed: 0.4 },
      categories: [{ categoryId: "a", name: "Makan", icon: null, total: 600, share: 0.6, average: 300, spike: true }],
    });
    expect(notes).toEqual(["Belum ada pemasukan tercatat di periode ini.", "Anggaran Makan sudah terpakai 80%, padahal bulan baru jalan 40%."]);
  });
  it("transaksi tunggal > 30%", () => {
    const t = (amount: number, label: string) => ({ id: label, occurredAt: now, amount, label });
    expect(buildNotes({ ...base, income: 5000, expense: 1000, biggest: [t(400, "Servis motor"), t(100, "Kopi")] })).toEqual([
      "Satu transaksi (Servis motor) makan 40% dari pengeluaran.",
    ]);
  });
  it("aman → kosong", () => {
    expect(buildNotes({ ...base, income: 5000, expense: 1000 })).toEqual([]);
  });
});
