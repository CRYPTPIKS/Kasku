"use client";

import { useActionState } from "react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { signupAction } from "./actions";

/** Daftar keluarga baru pakai kode KSD- dari admin. Telegram bisa disambung belakangan. */
export function SignupForm({ initialCode = "" }: { initialCode?: string }) {
  const [state, action, pending] = useActionState(signupAction, {});
  const v = state.values ?? {};
  return (
    <form action={action} className="space-y-4">
      {state.error && <Alert>{state.error}</Alert>}
      <div>
        <label htmlFor="code" className="label">
          Kode daftar
        </label>
        <input
          id="code"
          name="code"
          required
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="KSD-XXXXXX"
          className="input font-mono uppercase"
          defaultValue={v.code ?? initialCode}
        />
        <p className="mt-1 text-xs text-slate-500">Minta ke admin Kasku. Tanpa kode, pendaftaran nggak bisa.</p>
      </div>
      <div>
        <label htmlFor="name" className="label">
          Nama panggilan
        </label>
        <input id="name" name="name" required maxLength={60} autoComplete="given-name" className="input" defaultValue={v.name} />
      </div>
      <div>
        <label htmlFor="signup-email" className="label">
          Email
        </label>
        <input id="signup-email" name="email" type="email" required autoComplete="email" className="input" defaultValue={v.email} />
      </div>
      <div>
        <label htmlFor="signup-password" className="label">
          Kata sandi (min. 10 karakter)
        </label>
        <input id="signup-password" name="password" type="password" required minLength={10} autoComplete="new-password" className="input" />
      </div>
      <div>
        <label htmlFor="signup-confirm" className="label">
          Ulangi kata sandi
        </label>
        <input id="signup-confirm" name="confirm" type="password" required minLength={10} autoComplete="new-password" className="input" />
      </div>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Membuat ruang keuangan…" : "Daftar & masuk"}
      </Button>
      <p className="text-xs text-slate-500">
        Kamu dapat ruang keuangan sendiri, terpisah dari keluarga lain. Bot Telegram bisa disambung belakangan dari Pengaturan.{" "}
        <a href="/privasi" className="underline">
          Soal privasi
        </a>
      </p>
    </form>
  );
}
