import { NextResponse } from "next/server";
import { getCurrentSession } from "@/server/auth/current";

export const dynamic = "force-dynamic";

/**
 * Lapor "masih aktif" dari browser (penjaga idle, lihat components/layout/idle-guard.tsx).
 * Validasi sesi sekaligus memperpanjangnya (lastSeenAt). 401 = sesi sudah habis.
 */
export async function POST() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ active: false }, { status: 401 });
  return NextResponse.json({ active: true });
}
