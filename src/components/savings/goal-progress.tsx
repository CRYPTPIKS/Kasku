import Link from "next/link";
import { formatDate } from "@/lib/dates";
import { formatPercent, formatRupiah } from "@/lib/money";
import type { SavingsGoalStatus } from "@/server/services/savings";
import { Badge } from "@/components/ui/card";
import { Money } from "@/components/ui/money";
import { ProgressBar } from "@/components/ui/progress";

/** Satu baris progres target tabungan (dipakai halaman Tabungan & Dashboard). */
export function GoalProgress({ g, compact = false, href }: { g: SavingsGoalStatus; compact?: boolean; href?: string }) {
  const title = (
    <span className="truncate">
      {g.icon && <span aria-hidden>{g.icon} </span>}
      {g.name}
    </span>
  );
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
        <span className="flex min-w-0 items-center gap-2 font-medium">
          {href ? (
            <Link href={href} className="truncate hover:underline">
              {title}
            </Link>
          ) : (
            title
          )}
          {g.achieved && <Badge tone="green">Tercapai 🎉</Badge>}
          {!compact && g.shared && <Badge tone="blue">Bersama</Badge>}
          {!compact && g.overdue && <Badge tone="amber">Lewat tenggat</Badge>}
        </span>
        <span className="tabular shrink-0 text-slate-600">{formatPercent(Math.min(g.ratio, 9.99))}</span>
      </div>
      <ProgressBar ratio={g.ratio} tone="ok" />
      <p className="mt-1 text-xs text-slate-500">
        <Money value={g.saved} tone="plain" /> dari <Money value={g.target} tone="plain" />
        {!g.achieved && <> · kurang {formatRupiah(g.remaining)}</>}
        {!compact && g.targetDate && <> · tenggat {formatDate(g.targetDate)}</>}
        {!compact && g.perMonth !== null && !g.overdue && <> · nabung ±{formatRupiah(g.perMonth)}/bulan biar kekejar</>}
        {!compact && g.shared && !g.isMine && g.ownerName && <> · dibuat {g.ownerName}</>}
      </p>
    </div>
  );
}
