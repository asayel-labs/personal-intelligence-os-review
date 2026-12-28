"use client";

import { useEffect, useRef } from "react";

/**
 * Moves focus to the step heading when the step changes (not on first load), so keyboard and
 * screen-reader users land on the new step instead of a button that no longer exists.
 */
export function StepFocus({ step }: { step: string }) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    document.getElementById("onb-step-title")?.focus();
  }, [step]);
  return null;
}
