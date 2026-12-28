"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/Button";
import { decideAction } from "@/lib/external/actions";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";

type Labels = DictionaryShape["external"];

export function ConsentForm({ request, scopes, labels: X }: { request: string; scopes: string[]; labels: Labels }) {
  const L = X.consent;
  const [state, act, pending] = useActionState(decideAction, undefined);
  // Reading is what the app asked for; suggesting is the owner's to switch on.
  const [on, setOn] = useState(() => new Set(scopes.filter((s) => s !== "knowledge:propose")));
  const part = (s: string) => s === "evidence:read" || s === "history:read";
  const reads = on.has("knowledge:read");
  return (
    <form action={act} className="ext-form">
      <input type="hidden" name="request" value={request} />
      <fieldset className="st-choices">
        <legend className="label">{L.allows}</legend>
        {scopes.map((s) => (
          <label key={s} className="st-choice">
            <input type="checkbox" name={s} checked={on.has(s) && (reads || !part(s))} disabled={part(s) && !reads} onChange={(e) => { const v = e.target.checked; setOn((x) => { const n = new Set(x); if (v) n.add(s); else n.delete(s); return n; }); }} />
            <span>{X.scopes[s as keyof Labels["scopes"]].name}<span className="field-hint">{X.scopes[s as keyof Labels["scopes"]].hint}</span></span>
          </label>
        ))}
      </fieldset>
      <p>{L.never}</p>
      <p className="field-hint">{L.until}</p>
      {state?.error && <p className="field-error" role="alert">{L.errors[state.error]}</p>}
      <div className="st-actions">
        <Button type="submit" variant="solid" name="decision" value="allow" disabled={pending || (!reads && !on.has("knowledge:propose"))}>{pending ? L.working : L.allow}</Button>
        <Button type="submit" variant="line" name="decision" value="deny" disabled={pending}>{L.deny}</Button>
      </div>
    </form>
  );
}
