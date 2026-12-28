"use client";

import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { openAssistant } from "@/lib/nav";

/** The Today entry point to the assistant: hands the question to the global assistant drawer. */
export function AskForm({ label, placeholder, submit }: { label: string; placeholder: string; submit: string }) {
  const [q, setQ] = useState("");
  return (
    <form
      className="ask"
      onSubmit={(e) => {
        e.preventDefault();
        openAssistant(q.trim() || undefined);
      }}
    >
      <label htmlFor="today-ask" className="sr-only">
        {label}
      </label>
      <input
        id="today-ask"
        className="ask-input"
        placeholder={placeholder}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoComplete="off"
      />
      <button type="submit" className="ask-submit" aria-label={submit}>
        <Icon name="arrow" flip />
      </button>
    </form>
  );
}
