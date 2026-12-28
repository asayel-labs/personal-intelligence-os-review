export const navItems = [
  { key: "today", path: "" },
  { key: "brain", path: "/brain" },
  { key: "evolution", path: "/evolution" },
  { key: "gaps", path: "/questions" },
  { key: "council", path: "/council" },
  { key: "dream", path: "/dream" },
  { key: "inbox", path: "/inbox" },
  { key: "streams", path: "/sources" },
  { key: "settings", path: "/settings" },
] as const;

/**
 * Auth routes are only reachable signed out (the proxy redirects a session away from /sign-in), so
 * the shell shows just the wordmark and the language switch there: no app nav, no assistant.
 */
export function isAuthRoute(pathname: string): boolean {
  const rest = pathname.split("/").slice(2).join("/");
  return rest === "sign-in" || rest.startsWith("sign-in/") || rest.startsWith("auth/");
}

export type NavKey = (typeof navItems)[number]["key"];

/** Global event used by any screen to open the assistant (optionally with a question). */
export const ASSISTANT_EVENT = "pios:assistant";

export function openAssistant(question?: string) {
  window.dispatchEvent(new CustomEvent(ASSISTANT_EVENT, { detail: { question } }));
}
