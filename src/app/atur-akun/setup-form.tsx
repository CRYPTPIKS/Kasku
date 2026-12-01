"use client";

import { useActionState } from "react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { setupAccountAction } from "./actions";

export function SetupForm({ token, email }: { token: string; email: string }) {
  const [state, action, pending] = useActionState(setupAccountAction, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {state.error && <Alert>{state.error}</Alert>}
      <div>
        <label htmlFor="email" className="label">
          Email
        </label>
        <input id="email" name="email" type="email" autoComplete="email" required className="input" defaultValue={state.values?.email ?? email} />
      </div>
      <div>
        <label htmlFor="password" className="label">
          Kata sandi (min. 10 karakter)
        </label>
        <input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required className="input" />
      </div>
      <div>
        <label htmlFor="confirm" className="label">
          Ulangi kata sandi
        </label>
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={10} required className="input" />
      </div>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Menyimpan…" : "Simpan & lanjut masuk"}
      </Button>
    </form>
  );
}
