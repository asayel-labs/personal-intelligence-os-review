// Where each provider lives and whether this deployment can use it. Server only in practice:
// it reads the environment; it never returns a secret value to a caller other than lib/connectors.
import { parseKeyRing, type KeyRing } from "./crypto.ts";
import type { Provider } from "./types.ts";

type Env = Record<string, string | undefined>;

export const SCOPES: Record<Provider, string> = {
  // A GitHub App's reach is its registered permissions and the repositories chosen at installation.
  github: "",
  google_calendar: "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly",
  google_drive: "https://www.googleapis.com/auth/drive.file",
};

/**
 * A local simulator may stand in for the providers in tests: loopback addresses only, never on Vercel.
 * The interface says so whenever it is on, so a simulated stream cannot be mistaken for a real one.
 */
export function simulator(env: Env = process.env): string | null {
  const url = env.CONNECTORS_SIMULATOR?.replace(/\/+$/, "");
  return url && !env.VERCEL && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url) ? url : null;
}

export function endpoints(env: Env = process.env) {
  const sim = simulator(env);
  return {
    githubAuthorize: `${sim ? `${sim}/github` : "https://github.com"}/login/oauth/authorize`,
    githubToken: `${sim ? `${sim}/github` : "https://github.com"}/login/oauth/access_token`,
    githubApi: sim ? `${sim}/github-api` : "https://api.github.com",
    githubWeb: sim ? `${sim}/github` : "https://github.com",
    googleAuthorize: sim ? `${sim}/google/auth` : "https://accounts.google.com/o/oauth2/v2/auth",
    googleToken: sim ? `${sim}/google/token` : "https://oauth2.googleapis.com/token",
    googleRevoke: sim ? `${sim}/google/revoke` : "https://oauth2.googleapis.com/revoke",
    calendarApi: `${sim ? `${sim}/google-api` : "https://www.googleapis.com"}/calendar/v3`,
    driveApi: `${sim ? `${sim}/google-api` : "https://www.googleapis.com"}/drive/v3`,
  };
}

export const keyRing = (env: Env = process.env): KeyRing | null => parseKeyRing(env.TOKEN_ENC_KEYS, env.TOKEN_ENC_CURRENT);

export function clientOf(provider: Provider, env: Env = process.env): { id: string; secret: string } | null {
  const [id, secret] = provider === "github" ? [env.GITHUB_APP_CLIENT_ID, env.GITHUB_APP_CLIENT_SECRET] : [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET];
  return id && secret ? { id, secret } : null;
}

/** Ready to connect: a registered app and a key to encrypt what it returns. */
export const available = (provider: Provider, env: Env = process.env) => clientOf(provider, env) !== null && keyRing(env) !== null;

/** Where the owner chooses which repositories the app may read. */
export function installUrl(env: Env = process.env): string | null {
  const slug = env.GITHUB_APP_SLUG;
  return slug && /^[a-z0-9-]{1,100}$/i.test(slug) ? `${endpoints(env).githubWeb}/apps/${slug}/installations/new` : null;
}
