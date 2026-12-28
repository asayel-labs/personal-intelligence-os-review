"use client";

import { useState, type ComponentProps } from "react";
import { fmtDay } from "@/components/evolution/format";
import type { Locale } from "@/lib/i18n/config";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

type Props = Omit<ComponentProps<"input">, "type" | "id"> & {
  id: string;
  label: string;
  locale: Locale;
  hint?: string;
  error?: string;
};

/**
 * Native date input plus the chosen day written out in the page language. The browser draws the
 * input in its own locale (e.g. "mm/dd/yyyy" on an Arabic page); the note below it, wired with
 * aria-describedby, always reads in the page locale with the app's day formatter.
 */
export function DateField({ id, label, locale, hint, error, className, value, defaultValue, onChange, ...props }: Props) {
  const [own, setOwn] = useState(String(defaultValue ?? ""));
  const day = value !== undefined ? String(value) : own;
  const note = DAY_RE.test(day) ? fmtDay(day, locale) : "";
  const describedBy = [`${id}-day`, hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div className="field">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        type="date"
        className={["field-control latin", className].filter(Boolean).join(" ")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        value={value}
        defaultValue={value === undefined ? defaultValue : undefined}
        onChange={(e) => {
          if (value === undefined) setOwn(e.target.value);
          onChange?.(e);
        }}
        {...props}
      />
      <p id={`${id}-day`} className="field-hint field-day" suppressHydrationWarning>
        {note}
      </p>
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
