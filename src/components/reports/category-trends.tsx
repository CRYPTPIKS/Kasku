import { formatMonth } from "@/lib/dates";
import { formatRupiahCompact } from "@/lib/money";
import type { TrendReport } from "@/server/services/trends";
import { EmptyState } from "@/components/ui/card";

/** Tabel tren 6 bulan per kategori pengeluaran dengan batang mini. */
export function CategoryTrends({ report, limit = 8 }: { report: TrendReport; limit?: number }) {
  const items = report.items.filter((i) => i.current > 0 || i.average > 0).slice(0, limit);
  if (items.length === 0) return <EmptyState icon="📈" title="Belum ada data tren" description="Tren muncul setelah ada pengeluaran tercatat." />;
  const short = (key: string) => {
    const [y, m] = key.split("-").map(Number);
    return formatMonth(y!, m!).slice(0, 3);
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-slate-500">
            <th className="px-4 py-2 font-medium sm:px-5">Kategori</th>
            <th className="px-2 py-2 font-medium">
              <span className="sr-only">Grafik</span>
              <span aria-hidden className="tabular">
                {short(report.months[0]!)}–{short(report.months[report.months.length - 1]!)}
              </span>
            </th>
            <th className="whitespace-nowrap px-2 py-2 text-right font-medium">Bulan ini</th>
            <th className="hidden px-2 py-2 text-right font-medium sm:table-cell">Biasanya</th>
            <th className="hidden px-4 py-2 text-right font-medium sm:table-cell sm:px-5">Perubahan</th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => {
            const max = Math.max(1, ...t.series);
            const pct = t.change === null ? null : Math.round(t.change * 100);
            const pctText = pct === null ? "–" : pct === 0 ? "sama" : `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%`;
            const pctTone = pct === null ? "text-slate-400" : pct > 0 ? "text-red-600" : "text-emerald-600";
            return (
              <tr key={t.categoryId} className={`border-t border-slate-100 ${t.spike ? "bg-red-50/60" : ""}`}>
                <td className="px-4 py-2 sm:px-5">
                  <span className="whitespace-nowrap">
                    {t.icon ? `${t.icon} ` : ""}
                    {t.name}
                  </span>
                  {t.spike && <span className="ml-1 text-xs font-medium text-red-600">di atas biasanya</span>}
                  {report.hasBaseline && <span className="block text-xs text-slate-500 sm:hidden">biasanya {formatRupiahCompact(t.average)}</span>}
                </td>
                <td className="px-2 py-2">
                  <div className="flex h-8 items-end gap-0.5" title={t.series.map((v, i) => `${short(report.months[i]!)}: ${formatRupiahCompact(v)}`).join(" · ")}>
                    {t.series.map((v, i) => (
                      <div
                        key={i}
                        className={`w-2.5 rounded-sm ${i === t.series.length - 1 ? (t.spike ? "bg-red-500" : "bg-slate-700") : "bg-slate-300"}`}
                        style={{ height: `${Math.max(4, (v / max) * 100)}%` }}
                      />
                    ))}
                  </div>
                </td>
                <td className="tabular whitespace-nowrap py-2 pl-2 pr-4 text-right font-medium sm:px-2">
                  {formatRupiahCompact(t.current)}
                  {pct !== null && <span className={`block text-xs font-normal sm:hidden ${pctTone}`}>{pctText}</span>}
                </td>
                <td className="tabular hidden whitespace-nowrap px-2 py-2 text-right text-slate-600 sm:table-cell">{report.hasBaseline ? formatRupiahCompact(t.average) : "–"}</td>
                <td className={`tabular hidden whitespace-nowrap px-4 py-2 text-right sm:table-cell sm:px-5 ${pctTone}`}>{pctText}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!report.hasBaseline && <p className="px-4 pb-3 text-xs text-slate-500 sm:px-5">Riwayat belum 3 bulan penuh, jadi perbandingan dengan rata-rata belum dihitung.</p>}
    </div>
  );
}
