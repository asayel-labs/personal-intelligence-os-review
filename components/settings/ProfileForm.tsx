"use client";

import { useActionState } from "react";
import { TextField } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { updateProfile, type ProfileState } from "@/lib/auth/profile";

export function ProfileForm({
  defaultName,
  labels,
}: {
  defaultName: string;
  labels: { displayName: string; save: string; saved: string; error: string };
}) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(updateProfile, undefined);
  return (
    <form action={action} className="settings-form">
      <TextField
        id="profile-name"
        name="display_name"
        label={labels.displayName}
        defaultValue={defaultName}
        maxLength={120}
        autoComplete="name"
        error={state?.error ? labels.error : undefined}
      />
      <div className="settings-actions">
        <Button type="submit" variant="line" disabled={pending}>
          {labels.save}
        </Button>
        <span aria-live="polite" className="field-hint">
          {state?.ok ? labels.saved : ""}
        </span>
      </div>
    </form>
  );
}
