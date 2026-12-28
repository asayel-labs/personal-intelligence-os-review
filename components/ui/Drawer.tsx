"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconButton } from "./Button";

/**
 * Side drawer on the native <dialog> element: modal focus trap, Esc to close,
 * inert background and focus return come from the platform.
 */
export function Drawer({
  open,
  onClose,
  title,
  closeLabel,
  side = "end",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  closeLabel: string;
  side?: "start" | "end";
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="drawer"
      data-side={side}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        // Click on the backdrop (the dialog element itself, outside its content).
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-head">
        <h2 id={titleId} className="label">
          {title}
        </h2>
        <IconButton icon="close" label={closeLabel} onClick={onClose} />
      </div>
      <div className="drawer-body">{children}</div>
    </dialog>
  );
}
