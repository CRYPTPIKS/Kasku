import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_VERSION, copyrightLine, copyrightYear, creditShort, versionLabel } from "@/lib/app-info";
import { idleCutoff, isSessionIdle, shouldTouchSession, SESSION_IDLE_MINUTES } from "@/lib/session-idle";
import { goalKey, matchGoal, monthsUntil, savingsProgress, sumEntries } from "@/lib/savings";
import { parseSavingsCommand } from "@/lib/parsing/savings-text";

describe("versi & credit", () => {
  it("satu sumber versi, sama dengan package.json", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    expect(APP_VERSION).toBe("1.3");
    expect(pkg.version === APP_VERSION || pkg.version.startsWith(`${APP_VERSION}.`)).toBe(true);
    expect(versionLabel()).toBe("v1.3");
  });

  it("tahun hak cipta ikut tahun berjalan WIB", () => {
    expect(copyrightYear(new Date("2026-12-31T16:59:00Z"))).toBe(2026);
    expect(copyrightYear(new Date("2026-12-31T17:00:00Z"))).toBe(2027); // 1 Jan 2027 00.00 WIB
    expect(copyrightLine(new Date("2027-03-01T00:00:00Z"))).toBe("© 2027 CRYPT. Hak cipta dilindungi.");
    expect(creditShort(new Date("2026-06-01T00:00:00Z"))).toBe("© 2026 CRYPT · Kasku v1.3");
  });
});

describe("idle timeout sesi", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const ago = (m: number) => new Date(now.getTime() - m * 60_000);
  it("habis lewat 30 menit", () => {
    expect(SESSION_IDLE_MINUTES).toBe(30);
    expect(isSessionIdle(ago(29), now)).toBe(false);
    expect(isSessionIdle(ago(30), now)).toBe(false);
    expect(isSessionIdle(ago(31), now)).toBe(true);
    expect(idleCutoff(now).toISOString()).toBe(ago(30).toISOString());
  });
  it("lastSeenAt ditulis paling sering tiap menit", () => {
    expect(shouldTouchSession(new Date(now.getTime() - 30_000), now)).toBe(false);
    expect(shouldTouchSession(ago(1), now)).toBe(true);
  });
});

describe("progres target tabungan", () => {
  const now = new Date("2026-12-04T03:00:00Z");
  it("hitung sisa, rasio, tercapai", () => {
    expect(savingsProgress({ saved: 2_500_000, target: 10_000_000, now })).toMatchObject({ remaining: 7_500_000, ratio: 0.25, achieved: false, perMonth: null });
    expect(savingsProgress({ saved: 11_000_000, target: 10_000_000, now })).toMatchObject({ remaining: 0, achieved: true });
  });
  it("saran setoran per bulan sampai tenggat (bulan berjalan dihitung)", () => {
    expect(monthsUntil(new Date("2027-05-31T00:00:00Z"), now)).toBe(6);
    expect(monthsUntil(new Date("2026-12-20T00:00:00Z"), now)).toBe(1);
    expect(monthsUntil(new Date("2026-10-01T00:00:00Z"), now)).toBe(0);
    const p = savingsProgress({ saved: 0, target: 12_000_000, targetDate: new Date("2027-05-31T00:00:00Z"), now });
    expect(p).toMatchObject({ monthsLeft: 6, perMonth: 2_000_000, overdue: false });
    expect(savingsProgress({ saved: 0, target: 1, targetDate: new Date("2026-10-01T00:00:00Z"), now })).toMatchObject({ overdue: true, perMonth: null });
  });
  it("jumlah setor - ambil", () => {
    expect(sumEntries([{ kind: "deposit", amount: 500 }, { kind: "withdraw", amount: 200 }, { kind: "deposit", amount: 0.1 }])).toBe(300.1);
  });
  it("cocokkan nama target", () => {
    const goals = [{ name: "Dana Darurat 🚨" }, { name: "Liburan Bali" }, { name: "Liburan Jepang" }];
    expect(goalKey("Dana Darurat 🚨")).toBe("dana darurat");
    expect(matchGoal(goals, "dana darurat").goal?.name).toBe("Dana Darurat 🚨");
    expect(matchGoal(goals, "darurat").goal?.name).toBe("Dana Darurat 🚨");
    expect(matchGoal(goals, "liburan").goal).toBeNull();
    expect(matchGoal(goals, "liburan").candidates).toHaveLength(2);
    expect(matchGoal(goals, "bali").goal?.name).toBe("Liburan Bali");
    expect(matchGoal(goals, "mobil")).toEqual({ goal: null, candidates: [] });
    expect(matchGoal([{ name: "Satu-satunya" }], "").goal?.name).toBe("Satu-satunya");
  });
});

describe("urai perintah bot tabungan", () => {
  it.each([
    ["dana darurat 500rb", { name: "dana darurat", amount: 500_000, note: null, shared: false }],
    ["500rb dana darurat", { name: "dana darurat", amount: 500_000, note: null, shared: false }],
    ["liburan 1jt buat tiket pesawat", { name: "liburan", amount: 1_000_000, note: "tiket pesawat", shared: false }],
    ["bersama Liburan Bali 15jt", { name: "Liburan Bali", amount: 15_000_000, note: null, shared: true }],
    ["Liburan 2027 10jt", { name: "Liburan 2027", amount: 10_000_000, note: null, shared: false }],
    ["darurat Rp 250.000", { name: "darurat", amount: 250_000, note: null, shared: false }],
    ["100rb", { name: "", amount: 100_000, note: null, shared: false }],
    ["darurat", { name: "darurat", amount: null, note: null, shared: false }],
  ])("%s", (text, expected) => {
    expect(parseSavingsCommand(text)).toEqual(expected);
  });
});
