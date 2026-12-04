import "server-only";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import type { ServiceContext } from "../context";
import { isOwner } from "../access";
import { SESSION_COOKIE, validateSessionToken } from "./session";

/** Ambil sesi aktif (di-cache per request). */
export const getCurrentSession = cache(async () => {
  const store = await cookies();
  return validateSessionToken(store.get(SESSION_COOKIE)?.value);
});

/** Wajib login; arahkan ke /login bila belum. */
export async function requireUser() {
  const session = await getCurrentSession();
  if (!session) {
    // Masih ada cookie tapi sesinya sudah tidak berlaku (mis. 30 menit nganggur): kasih tahu di halaman Masuk.
    const hadCookie = Boolean((await cookies()).get(SESSION_COOKIE)?.value);
    redirect(hadCookie ? "/login?habis=1" : "/login");
  }
  const membership = session.user.memberships[0];
  if (!membership) redirect("/login?error=no_household");
  const ctx: ServiceContext = {
    householdId: membership.householdId,
    userId: session.user.id,
    role: membership.role,
    source: "web",
  };
  return { user: session.user, ctx, sessionId: session.id };
}

/** Halaman khusus pemilik (usaha, hutang, investasi, impor): anggota lain dapat 404. */
export async function requireOwnerUser() {
  const r = await requireUser();
  if (!isOwner(r.ctx)) notFound();
  return r;
}

/** Panel admin server (versi publik): selain admin server dapat 404. */
export async function requirePlatformAdminUser() {
  const r = await requireUser();
  if (!r.user.isPlatformAdmin) notFound();
  return r;
}

/** Untuk route handler API: kembalikan null alih-alih redirect. */
export async function getApiContext(): Promise<ServiceContext | null> {
  const session = await getCurrentSession();
  const membership = session?.user.memberships[0];
  if (!session || !membership) return null;
  return { householdId: membership.householdId, userId: session.user.id, role: membership.role, source: "web" };
}
