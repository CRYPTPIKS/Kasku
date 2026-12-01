import type { ReactNode } from "react";
import Link from "next/link";
import { addDays, formatDate, formatMonth, monthRange, toDateInput } from "@/lib/dates";
import { formatPercent } from "@/lib/money";
import type { DapurSummary } from "@/server/services/dapur";
import { Badge, Card, CardHeader } from "../ui/card";
import { Money } from "../ui/money";
import { ProgressBar } from "../ui/progress";

/** Tautan ke daftar transaksi Dapur sebulan. */
export function dapurHref(d: Pick<DapurSummary, "month">) {
  const { start, end } = monthRange(d.month.year, d.month.month);
  return `/transaksi?dapur=1&from=${toDateInput(start)}&to=${toDateInput(addDays(end, -1))}`;
}

/** Kartu Dapur (pos belanja bersama): total, anggaran & sisa, siapa belanja, rincian. */
export function DapurCard({ d, detailed = false, children }: { d: DapurSummary; detailed?: boolean; children?: ReactNode }) {
  const tone = d.level === "none" ? "neutral" : d.level;
  return (
    <Card>
      <CardHeader
        title="🍳 Dapur"
        subtitle={`Belanja bersama ${formatMonth(d.month.year, d.month.month)} · kelihatan berdua`}
        action={
          <Link href={dapurHref(d)} className="text-sm font-medium text-brand-700">
            Rincian
          </Link>
        }
      />
      <div className="px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm text-slate-600">
            <Money value={d.spent} className="text-lg font-semibold text-slate-900" />
            {d.budget !== null && (
              <>
                {" "}
                dari <Money value={d.budget} tone="plain" />
              </>
            )}
          </p>
          {d.level === "over" && <Badge tone="red">Terlampaui</Badge>}
          {d.level === "warn" && <Badge tone="amber">Hampir habis</Badge>}
        </div>
        <p className="text-xs text-slate-500">{d.count} transaksi dari kalian berdua</p>
        {d.budget !== null && d.remaining !== null ? (
          <>
            <div className="mt-2">
              <ProgressBar ratio={d.ratio} tone={tone} />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {d.remaining >= 0 ? (
                <>
                  Sisa <Money value={d.remaining} tone="plain" /> · {formatPercent(d.ratio)}
                  {d.dailyAllowance > 0 && (
                    <>
                      {" "}
                      · sekitar <Money value={Math.floor(d.dailyAllowance)} tone="plain" />/hari
                    </>
                  )}
                </>
              ) : (
                <>
                  Lebih <Money value={-d.remaining} tone="plain" /> · {formatPercent(d.ratio)}
                </>
              )}
            </p>
          </>
        ) : (
          <p className="mt-1 text-xs text-slate-500">Belum ada anggaran Dapur per bulan.</p>
        )}

        {d.byPerson.length > 1 && (
          <dl className="mt-3 space-y-1 text-sm">
            {d.byPerson.map((p) => (
              <div key={p.userId ?? "-"} className="flex justify-between gap-2">
                <dt className="text-slate-600">{p.name}</dt>
                <dd>
                  <Money value={p.total} tone="plain" />
                </dd>
              </div>
            ))}
          </dl>
        )}

        {detailed && d.byCategory.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Per kategori</p>
            <dl className="space-y-1 text-sm">
              {d.byCategory.slice(0, 6).map((c) => (
                <div key={c.categoryId ?? "-"} className="flex justify-between gap-2">
                  <dt className="truncate text-slate-600">
                    {c.icon && <span aria-hidden>{c.icon} </span>}
                    {c.name}
                  </dt>
                  <dd>
                    <Money value={c.total} tone="plain" />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}

        {detailed && d.items.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Terakhir</p>
            <ul className="divide-y divide-slate-100 text-sm">
              {d.items.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 py-1.5">
                  <Link href={`/transaksi/${t.id}`} className="min-w-0 flex-1 hover:underline">
                    <span className="block truncate">{t.description || t.category?.name || "Belanja"}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {formatDate(t.occurredAt)}
                      {t.createdBy && <> · {t.createdBy}</>}
                      {t.accountName && <> · {t.accountName}</>}
                    </span>
                  </Link>
                  <Money value={-t.amount} tone="expense" className="shrink-0" />
                </li>
              ))}
            </ul>
          </div>
        )}
        {children}
      </div>
    </Card>
  );
}
