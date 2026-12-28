// Is this environment ready for the connected accounts and outside tools? Reads names and shapes, asks each
// provider whether it knows the client (with a made-up code, so nothing is signed in), and prints the addresses to
// register. Never prints a value. Run by the owner:
//   node --env-file=.env.local --experimental-strip-types scripts/v2/setup-check.ts [https://production-address]
import { clientOf, endpoints, installUrl, keyRing, simulator } from "../../lib/connectors/config.ts";

const env = process.env;
let missing = 0;
const say = (ok: boolean, name: string, hint = "") => { if (!ok) missing++; console.log(`${ok ? "ok     " : "MISSING"} ${name}${ok || !hint ? "" : ` — ${hint}`}`); };
const site = (process.argv[2] ?? env.SITE_URL ?? "http://localhost:3100").replace(/\/+$/, "");

say(/^https:\/\/[^/]+$/.test(site) || /^http:\/\/localhost:\d+$/.test(site), "SITE_URL", "https://… with no path");
say(keyRing() !== null, "TOKEN_ENC_KEYS and TOKEN_ENC_CURRENT", "v1:<32 random bytes in base64>, and v1");
say(clientOf("github") !== null, "GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET");
say(installUrl() !== null, "GITHUB_APP_SLUG", "the name in github.com/apps/<name>");
say(clientOf("google_drive") !== null, "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET");
if (simulator()) console.log("note    CONNECTORS_SIMULATOR is on: the answers below come from the local simulator");

const at = endpoints();
async function known(name: string, url: string, client: { id: string; secret: string } | null, redirect: string) {
  if (!client) return;
  const body = new URLSearchParams({ client_id: client.id, client_secret: client.secret, code: "made-up", grant_type: "authorization_code", redirect_uri: redirect, code_verifier: "x".repeat(43) });
  try {
    const r = await fetch(url, { method: "POST", body, headers: { accept: "application/json", "user-agent": "personal-knowledge-connector" }, signal: AbortSignal.timeout(10_000) });
    const error = String(((await r.json()) as { error?: unknown }).error ?? "");
    // Refusing the code means that the client itself was accepted.
    if (["bad_verification_code", "invalid_grant"].includes(error)) say(true, `${name} knows this client and secret`);
    else if (error === "redirect_uri_mismatch") say(false, `${name}: the callback address is not registered`, redirect);
    else say(false, `${name} did not accept the client`, /^[a-z_]{1,60}$/.test(error) ? error : `status ${r.status}`);
  } catch {
    say(false, `${name} could not be reached`);
  }
}
const callback = (p: string) => `${site}/api/connect/${p}/callback`;
await known("GitHub", at.githubToken, clientOf("github"), callback("github"));
await known("Google", at.googleToken, clientOf("google_drive"), callback("google_drive"));

console.log(`\nAddresses to register for ${site}`);
console.log(`  GitHub App, callback URL:            ${callback("github")}`);
console.log(`  Google client, redirect URI 1 of 2:  ${callback("google_calendar")}`);
console.log(`  Google client, redirect URI 2 of 2:  ${callback("google_drive")}`);
console.log(`  Claude and ChatGPT, server address:  ${site}/api/mcp`);
process.exit(missing ? 1 : 0);
