import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

type Variant = "solid" | "line" | "quiet";

const cls = (variant: Variant, extra?: string) =>
  ["btn", `btn-${variant}`, extra].filter(Boolean).join(" ");

export function Button({
  variant = "line",
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: Variant }) {
  return <button type={type} className={cls(variant, className)} {...props} />;
}

export function LinkButton({
  variant = "line",
  className,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant }) {
  return <Link className={cls(variant, className)} {...props} />;
}

export function IconButton({
  icon,
  label,
  className,
  type = "button",
  ...props
}: Omit<ComponentProps<"button">, "children"> & { icon: IconName; label: string }) {
  return (
    <button
      type={type}
      className={["icon-btn", className].filter(Boolean).join(" ")}
      aria-label={label}
      title={label}
      {...props}
    >
      <Icon name={icon} />
    </button>
  );
}

export function ButtonRow({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--s-3)", alignItems: "center" }}>
      {children}
    </div>
  );
}
