"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { TextField } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { deleteAccountAction, reauthenticateAction, type DeleteAccountState, type ReauthState } from "@/lib/auth/account";
import { deletionConfirmed } from "@/lib/auth/reauth-policy";
import type { Locale } from "@/lib/i18n/config";

export type PrivacyLabels = {
  exportTitle: string;
  retentionTitle: string;
  dangerTitle: string;
  exportText: string;
  export: string;
  exportObsidian: string;
  reauth: {
    title: string;
    text: string;
    password: string;
    submit: string;
    pending: string;
    confirmed: string;
    expired: string;
    errors: Record<"invalid" | "credentials" | "rateLimited" | "unavailable", string>;
  };
  deleteTitle: string;
  delete: string;
  deleteText: string;
  deleteConfirmLabel: string;
  deleteConfirmHint: string;
  deleting: string;
  deleteDemo: string;
  deleteErrors: Record<"reauth" | "confirm" | "demo" | "storage" | "failed", string>;
  retention: string;
};

/**
 * Privacy & data: an inline password confirmation (no modal) unlocks the full exports
 * and account deletion for five minutes. The page only reflects the state; the export route and the
 * delete action verify the confirmation on the server. Deletion asks for the account email typed out.
 */
export function PrivacyControls({
  locale,
  email,
  isDemo,
  initialUntil,
  labels: L,
}: {
  locale: Locale;
  email: string;
  isDemo: boolean;
  initialUntil: number | null;
  labels: PrivacyLabels;
}) {
  // The confirmation can be given beside the export or beside the deletion: one answer unlocks both.
  const box = useRef<HTMLDivElement>(null);
  const [asked, setAsked] = useState<"export" | "delete">("export");
  const [reauth, reauthAction, reauthPending] = useActionState<ReauthState, FormData>(reauthenticateAction, undefined);
  // Unix seconds the confirmation lasts until; a newer confirmation always ends later.
  const until = reauth?.ok ? reauth.until : initialUntil;
  // The confirmation that ran out (timer) or that the server no longer accepted.
  const [expiredFor, setExpiredFor] = useState<number | null>(null);
  const unlocked = until !== null && expiredFor !== until;

  const [del, deleteAction, deletePending] = useActionState<DeleteAccountState, FormData>(async (prev, fd) => {
    const r = await deleteAccountAction(prev, fd);
    if (r?.error === "reauth") setExpiredFor(until);
    return r;
  }, undefined);
  const [typed, setTyped] = useState("");

  // Lock again when the five minutes are over, so an export link is never offered after expiry.
  useEffect(() => {
    if (until === null) return;
    const id = setTimeout(() => setExpiredFor(until), Math.max(0, until * 1000 - Date.now()));
    return () => clearTimeout(id);
  }, [until]);

  // A wrong password: focus returns to the field, which is described by the error.
  // A confirmation: focus moves to the status line that replaced the form.
  useEffect(() => {
    const at = (sel: string) => box.current?.querySelector<HTMLElement>(`[data-confirm="${asked}"] ${sel}`)?.focus();
    if (reauth && !reauth.ok) at("input");
    if (reauth?.ok) at("[role=status]");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new answer moves the focus
  }, [reauth]);

  const reauthError = reauth && !reauth.ok ? L.reauth.errors[reauth.error] : undefined;
  const expired = until !== null && expiredFor === until;

  const identity = (where: "export" | "delete") => unlocked ? (
    <p tabIndex={-1} className="field-hint" role="status">{L.reauth.confirmed}</p>
  ) : (
    <>
      <p>{L.reauth.text}</p>
      <form className="settings-form" action={reauthAction} onSubmit={() => setAsked(where)}>
        <TextField
          id={where === "export" ? "reauth-password" : "reauth-password-delete"}
          name="password"
          type="password"
          label={L.reauth.password}
          autoComplete="current-password"
          dir="ltr"
          required
          minLength={8}
          maxLength={72}
          error={asked === where ? reauthError : undefined}
        />
        <div className="settings-actions">
          <Button type="submit" variant="line" disabled={reauthPending} aria-busy={reauthPending || undefined}>
            {reauthPending ? L.reauth.pending : L.reauth.submit}
          </Button>
        </div>
      </form>
      {expired && !reauthError && <p className="field-hint" role="status">{L.reauth.expired}</p>}
    </>
  );

  return (
    <div className="settings-body" ref={box}>
      <details className="fold" data-confirm="export">
        <summary>{L.exportTitle}</summary>
        <p>{L.exportText}</p>
        {identity("export")}
        {unlocked && (
          <div className="settings-actions">
            <a className="btn btn-line" href={`/${locale}/settings/export?format=json`} download>
              {L.export}
            </a>
            <a className="btn btn-line" href={`/${locale}/settings/export?format=obsidian`} download>
              {L.exportObsidian}
            </a>
          </div>
        )}
      </details>
      <details className="fold">
        <summary>{L.retentionTitle}</summary>
        <p className="settings-note">{L.retention}</p>
      </details>

      <section className="settings-danger" aria-labelledby="set-delete">
        <h3 id="set-delete" className="label">{L.dangerTitle}</h3>
        <details className="fold" data-confirm="delete">
          <summary>{L.deleteTitle}</summary>
          <p>{L.deleteText}</p>
          {!isDemo && identity("delete")}
      {isDemo ? (
            <p className="field-hint">{L.deleteDemo}</p>
          ) : (
            unlocked && (
              <form className="settings-form" action={deleteAction}>
                <TextField
                  id="delete-confirm"
                  name="confirm"
                  type="email"
                  inputMode="email"
                  label={L.deleteConfirmLabel}
                  hint={L.deleteConfirmHint}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  required
                  maxLength={254}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  error={del?.error ? L.deleteErrors[del.error] : undefined}
                />
                <div className="settings-actions">
                  <Button
                    type="submit"
                    variant="line"
                    className="btn-danger"
                    disabled={deletePending || !deletionConfirmed(typed, email)}
                    aria-busy={deletePending || undefined}
                  >
                    {deletePending ? L.deleting : L.delete}
                  </Button>
                </div>
              </form>
            )
          )}
        </details>
      </section>
    </div>
  );
}
