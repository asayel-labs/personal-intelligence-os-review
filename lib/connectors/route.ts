import "server-only";
import type { NextRequest } from "next/server";
import { defaultLocale } from "@/lib/i18n/config";
import type { Provider } from "./types";

/** The public origin: configured in deployments, the request's own only on this machine. */
export function origin(request: NextRequest): string {
  const configured = process.env.SITE_URL?.replace(/\/+$/, "");
  return configured && /^https?:\/\/[^/\s]+$/.test(configured) ? configured : request.nextUrl.origin;
}
export const callbackUrl = (request: NextRequest, provider: Provider) => `${origin(request)}/api/connect/${provider}/callback`;
/** Accounts are managed in one place: every sign-in ends there. */
export const settingsUrl = (request: NextRequest, q: Record<string, string>) => `${origin(request)}/${defaultLocale}/settings?${new URLSearchParams(q)}#set-connections`;
export const COOKIE_PATH = "/api/connect";
