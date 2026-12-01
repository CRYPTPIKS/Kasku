import { describe, expect, it } from "vitest";
import { jakartaMidnight } from "@/lib/dates";
import { describeSchedule, dueOnOrAfter, nextDue, parseRecurringText } from "@/lib/recurring";

const d = (y: number, m: number, day: number) => jakartaMidnight(y, m, day);
const now = new Date("2026-12-01T03:00:00Z"); // Selasa 1 Des 2026, 10.00 WIB

describe("jadwal", () => {
  it("bulanan: tanggal 31 dipotong ke akhir bulan", () => {
    const s = { frequency: "monthly" as const, day: 31 };
    expect(dueOnOrAfter(s, d(2027, 2, 1))).toEqual(d(2027, 2, 28));
    expect(nextDue(s, d(2027, 2, 28))).toEqual(d(2027, 3, 31));
    expect(nextDue(s, d(2026, 12, 31))).toEqual(d(2027, 1, 31));
  });
  it("bulanan: hari ini masih dihitung, lewat → bulan depan", () => {
    const s = { frequency: "monthly" as const, day: 5 };
    expect(dueOnOrAfter(s, d(2026, 12, 5))).toEqual(d(2026, 12, 5));
    expect(dueOnOrAfter(s, d(2026, 12, 6))).toEqual(d(2027, 1, 5));
  });
  it("mingguan & tahunan", () => {
    expect(dueOnOrAfter({ frequency: "weekly", day: 1 }, now)).toEqual(d(2026, 12, 7)); // Senin depan
    expect(dueOnOrAfter({ frequency: "weekly", day: 2 }, now)).toEqual(d(2026, 12, 1)); // Selasa = hari ini
    expect(nextDue({ frequency: "weekly", day: 2 }, d(2026, 12, 1))).toEqual(d(2026, 12, 8));
    expect(dueOnOrAfter({ frequency: "yearly", day: 17, month: 8 }, now)).toEqual(d(2027, 8, 17));
    expect(dueOnOrAfter({ frequency: "yearly", day: 29, month: 2 }, d(2027, 1, 1))).toEqual(d(2027, 2, 28));
  });
  it("deskripsi", () => {
    expect(describeSchedule({ frequency: "monthly", day: 5 })).toBe("tiap tanggal 5");
    expect(describeSchedule({ frequency: "weekly", day: 1 })).toBe("tiap Senin");
    expect(describeSchedule({ frequency: "yearly", day: 17, month: 8 })).toBe("tiap 17 Agustus");
  });
});

describe("parseRecurringText", () => {
  const p = (s: string) => parseRecurringText(s, now);
  it("bulanan", () => {
    expect(p("kos 1,5jt tiap tgl 5 pakai bca")).toEqual({ frequency: "monthly", day: 5, count: null, rest: "kos 1,5jt pakai bca" });
    expect(p("spotify 55rb setiap tanggal 12 dari bca")).toMatchObject({ frequency: "monthly", day: 12 });
    expect(p("netflix 54rb tiap bulan pakai bca")).toMatchObject({ frequency: "monthly", day: 1 });
    expect(p("cicilan hp 500rb tiap tgl 10 12x pakai bca")).toMatchObject({ frequency: "monthly", day: 10, count: 12, rest: "cicilan hp 500rb pakai bca" });
  });
  it("mingguan: 'tiap minggu' = mingguan, 'tiap hari minggu' = hari Minggu", () => {
    expect(p("arisan 200rb tiap senin pakai cash")).toMatchObject({ frequency: "weekly", day: 1, rest: "arisan 200rb pakai cash" });
    expect(p("jajan anak 100rb tiap minggu cash")).toMatchObject({ frequency: "weekly", day: 2 });
    expect(p("gereja 50rb tiap hari minggu cash")).toMatchObject({ frequency: "weekly", day: 7 });
  });
  it("tahunan & bukan jadwal", () => {
    expect(p("domain 150rb tiap tahun 17 agustus bca")).toMatchObject({ frequency: "yearly", day: 17, month: 8, rest: "domain 150rb bca" });
    expect(p("kopi 20rb pakai cash")).toBeNull();
  });
});
