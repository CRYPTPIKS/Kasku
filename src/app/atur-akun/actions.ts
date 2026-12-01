"use server";

import { redirect } from "next/navigation";
import { runAction, type ActionState } from "@/server/action-result";
import { completeAccountSetup } from "@/server/services/family";

export async function setupAccountAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const password = String(fd.get("password") ?? "");
  if (password !== String(fd.get("confirm") ?? "")) return { error: "Konfirmasi kata sandi tidak sama.", values: { email: String(fd.get("email") ?? "") } };
  const res = await runAction(async () => {
    await completeAccountSetup({ token: String(fd.get("token") ?? ""), email: String(fd.get("email") ?? ""), password });
  }, { email: String(fd.get("email") ?? "") });
  if (res.error) return res;
  redirect("/login?setup=1");
}
