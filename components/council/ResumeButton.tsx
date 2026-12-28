"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { resumeSessionAction } from "@/lib/council/actions";

/** Resumes a session stopped by one failed call, then runs only the missing step (?run=1). */
export function ResumeButton({ sessionId, label, working, failed }: { sessionId: string; label: string; working: string; failed: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  const router = useRouter();
  const path = usePathname();
  return (
    <div className="cr-resume">
      <Button
        variant="solid"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            setError(false);
            const r = await resumeSessionAction({ sessionId });
            if (r.status === "ok") router.replace(`${path}?run=1`);
            else setError(true);
          })
        }
      >
        {pending ? working : label}
      </Button>
      {error && (
        <p className="cr-muted" role="alert">
          {failed}
        </p>
      )}
    </div>
  );
}
