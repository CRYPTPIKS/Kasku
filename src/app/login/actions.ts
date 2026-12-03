"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { login } from "@/server/auth/login";
import { createSession } from "@/server/auth/session";
import { signupWithCodeWeb } from "@/server/services/signup";
import { SESSION_COOKIE, revokeSession } from "@/server/auth/session";
import { runAction, type ActionState } from "@/server/action-result";
import { cookieSecure } from "@/server/env";

async function clientMeta() {
  const h = await headers();
  return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip"), userAgent: h.get("user-agent") };
}

async function setSessionCookie(token: string, expiresAt: Date) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: "/",
    expires: expiresAt,
  });
}

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const result = await runAction(async () => {
    if (!email || !password) return { error: "Isi email dan kata sandi." };
    const { ip, userAgent } = await clientMeta();
    const { token, expiresAt } = await login({ email, password, ip, userAgent });
    await setSessionCookie(token, expiresAt);
  }, { email });
  if (result.error) return result;
  redirect("/");
}

/** Daftar keluarga baru dari halaman Masuk pakai kode KSD- dari admin, lalu langsung masuk. */
export async function signupAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const values = { code: String(fd.get("code") ?? ""), name: String(fd.get("name") ?? ""), email: String(fd.get("email") ?? "") };
  const password = String(fd.get("password") ?? "");
  if (password !== String(fd.get("confirm") ?? "")) return { error: "Konfirmasi kata sandi tidak sama.", values };
  const result = await runAction(async () => {
    const { ip, userAgent } = await clientMeta();
    const made = await signupWithCodeWeb({ ...values, password, ip });
    const { token, expiresAt } = await createSession(made.user.id, { ipAddress: ip, userAgent });
    await setSessionCookie(token, expiresAt);
  }, values);
  if (result.error) return result;
  redirect("/pengaturan?baru=1#telegram");
}

export async function logoutAction() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await revokeSession(token);
  store.delete(SESSION_COOKIE);
  redirect("/login");
}
