"use client";

import { Suspense, useActionState, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { TextField } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { signIn, signUp, type AuthState } from "@/lib/auth/actions";

export type AuthLabels = {
  email: string;
  password: string;
  passwordHint: string;
  signIn: string;
  signUp: string;
  switchToSignUp: string;
  switchToSignIn: string;
  pending: string;
  checkEmail: string;
  accountDeleted: string;
  errors: Record<"invalid" | "credentials" | "unconfirmed" | "rateLimited" | "exists" | "generic" | "callback", string>;
};

type Mode = "signIn" | "signUp";

export type AuthHeaderLabels = { eyebrow: string; eyebrowSignUp: string; title: string; lede: string };

/**
 * Sign-in page body. Holds the mode so the page heading follows it; the form reads search params,
 * so only the form sits behind Suspense and the heading still prerenders.
 */
export function AuthPanel({ header, labels }: { header: AuthHeaderLabels; labels: AuthLabels }) {
  const [mode, setMode] = useState<Mode>("signIn");
  return (
    <>
      <PageHeader eyebrow={mode === "signIn" ? header.eyebrow : header.eyebrowSignUp} title={header.title} lede={header.lede} />
      <Suspense fallback={null}>
        <AuthForm labels={labels} mode={mode} onModeChange={setMode} />
      </Suspense>
    </>
  );
}

function AuthForm({ labels, mode, onModeChange: setMode }: { labels: AuthLabels; mode: Mode; onModeChange: (m: Mode) => void }) {
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [inState, inAction, inPending] = useActionState<AuthState, FormData>(signIn, undefined);
  const [upState, upAction, upPending] = useActionState<AuthState, FormData>(signUp, undefined);
  const params = useSearchParams();
  const callbackError = params.get("error") === "callback";
  const accountDeleted = params.get("deleted") === "1";

  const state = mode === "signIn" ? inState : upState;
  const pending = inPending || upPending;
  const errorText = state?.error ? labels.errors[state.error] : callbackError && !state ? labels.errors.callback : undefined;

  // After a failed submit the button re-renders and focus falls to <body>: move it to the error.
  useEffect(() => {
    if (state?.error) errorRef.current?.focus();
  }, [state]);

  return (
    <form className="auth-form" action={mode === "signIn" ? inAction : upAction} noValidate={false}>
      <TextField
        id="auth-email"
        name="email"
        type="email"
        label={labels.email}
        autoComplete="email"
        inputMode="email"
        dir="ltr"
        required
        maxLength={254}
        defaultValue={state?.email}
      />
      <TextField
        id="auth-password"
        name="password"
        type="password"
        label={labels.password}
        hint={mode === "signUp" ? labels.passwordHint : undefined}
        autoComplete={mode === "signIn" ? "current-password" : "new-password"}
        dir="ltr"
        required
        minLength={8}
        maxLength={72}
      />
      <div aria-live="polite" className="auth-status">
        {errorText && (
          <p ref={errorRef} className="field-error" role="alert" tabIndex={-1}>
            {errorText}
          </p>
        )}
        {state?.notice === "checkEmail" && <p className="auth-notice">{labels.checkEmail}</p>}
        {accountDeleted && !state && <p className="auth-notice">{labels.accountDeleted}</p>}
      </div>
      <Button type="submit" variant="solid" disabled={pending} aria-busy={pending || undefined}>
        {pending ? labels.pending : mode === "signIn" ? labels.signIn : labels.signUp}
      </Button>
      <button type="button" className="btn btn-quiet auth-switch" onClick={() => setMode(mode === "signIn" ? "signUp" : "signIn")}>
        {mode === "signIn" ? labels.switchToSignUp : labels.switchToSignIn}
      </button>
    </form>
  );
}
