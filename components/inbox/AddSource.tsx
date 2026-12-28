"use client";

import { useState, type ReactNode } from "react";

/**
 * The folded "add" form. Whether it starts open is decided once, on arrival: storing the first source refreshes the
 * page, and a form that folded itself then would hide the result it has just written.
 */
export function AddSource({ label, startOpen, children }: { label: string; startOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <details className="ibx-add" open={open} onToggle={(e) => e.target === e.currentTarget && setOpen(e.currentTarget.open)}>
      <summary className="btn btn-solid ibx-add-btn">{label}</summary>
      <div className="ibx-add-body">{children}</div>
    </details>
  );
}
