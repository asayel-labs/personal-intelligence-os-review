// The pure rules of outside access — who may ask, where an answer may go, what a tool receives.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changesInput, document, fetchArgs, searchArgs, searchInput, found, namedKinds, wordForms } from "../../lib/external/format.ts";
import { answerUrl, challengeOf, knownClient, readClient, readRequest, redirectAllowed, serverMetadata, serverOrigin, type Client } from "../../lib/external/oauth.ts";

const O = "https://pios.example";
const code: Client = { id: "https://claude.ai/oauth/claude-code-client-metadata", name: "Claude Code", host: "claude.ai", redirectUris: ["http://localhost/callback", "http://127.0.0.1/callback"] };
const web: Client = { id: "https://chatgpt.com/oauth/client.json", name: "ChatGPT", host: "chatgpt.com", redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect", "https://evil.example/x"] };

test("only known hosts and paths identify an app", () => {
  for (const ok of [code.id, web.id, "https://chatgpt.com/oauth/abc/client.json"]) assert.ok(knownClient(ok, {}), ok);
  for (const no of ["https://claude.ai/oauth/../share/x", "https://claude.ai.evil.example/oauth/x", "https://claude.ai@evil.example/oauth/", "http://claude.ai/oauth/x", "https://claude.ai/other", "https://claude.ai:444/oauth/x", "https://u:p@claude.ai/oauth/x", "https://claude.ai/oauth/x#y", "http://169.254.169.254/", "x", ""]) assert.ok(!knownClient(no, {}), no);
  assert.ok(knownClient("https://tool.example/id.json", { MCP_CLIENTS: "https://tool.example/, http://insecure.example/" }));
  assert.ok(!knownClient("http://insecure.example/id.json", { MCP_CLIENTS: "http://insecure.example/" }));
});

test("an app's document must be about itself, and its name is cleaned", () => {
  const doc = { client_id: code.id, client_name: "Claude\u202e Code\n", redirect_uris: ["http://localhost/callback"] };
  assert.equal(readClient(code.id, doc)?.name, "Claude Code");
  assert.equal(readClient(web.id, doc), null);
  assert.equal(readClient(code.id, { ...doc, client_name: "\u200b" }), null);
  assert.equal(readClient(code.id, { ...doc, redirect_uris: [] }), null);
});

test("return addresses: any port on this device, exact elsewhere, never another host", () => {
  for (const ok of ["http://localhost:5555/callback", "http://127.0.0.1:1/callback", "http://localhost/callback"]) assert.ok(redirectAllowed(code, ok), ok);
  for (const no of ["http://localhost:5555/other", "http://localhost:5555/callback?x=1", "https://localhost:5555/callback", "http://[::1]:5/callback", "http://localhost.evil.example/callback", "http://a@localhost:1/callback", "javascript:alert(1)", ""]) assert.ok(!redirectAllowed(code, no), no);
  assert.ok(redirectAllowed(web, web.redirectUris[0]));
  assert.ok(!redirectAllowed(web, web.redirectUris[0] + "/"));
  assert.ok(!redirectAllowed(web, "https://evil.example/x"), "listed, but not the app's own host");
});

test("a request needs S256, this resource and a known permission", () => {
  const q = (over: Record<string, string> = {}) => new URLSearchParams({ response_type: "code", client_id: code.id, redirect_uri: "http://localhost:1/callback", code_challenge: challengeOf("v".repeat(43)), code_challenge_method: "S256", ...over });
  const err = (p: URLSearchParams) => { const r = readRequest(p, O); return r.ok ? r.request.scopes : r.error; };
  assert.deepEqual(err(q()), ["knowledge:read", "evidence:read", "history:read", "knowledge:propose"]);
  assert.deepEqual(err(q({ scope: "history:read offline_access" })), ["knowledge:read", "history:read"]);
  assert.equal(err(q({ scope: "knowledge:write" })), "invalid_scope");
  assert.equal(err(q({ code_challenge_method: "plain" })), "invalid_request");
  assert.equal(err(q({ code_challenge: "short" })), "invalid_request");
  assert.equal(err(q({ response_type: "token" })), "unsupported_response_type");
  assert.equal(err(q({ resource: `${O}/api/mcp/` })), "invalid_target");
  const twice = q(); twice.append("scope", "a"); twice.append("scope", "b");
  assert.equal(err(twice), "invalid_request");
});

test("an answer names the issuer, exactly as the metadata does, and keeps the app's own query", () => {
  const u = new URL(answerUrl("https://chatgpt.com/cb?k=1", O, "s&t", { code: "c" }));
  assert.deepEqual([...u.searchParams], [["k", "1"], ["code", "c"], ["state", "s&t"], ["iss", O]]);
  assert.equal(serverMetadata(O).issuer, O);
});

test("the public address is configured; a request can only name this device", () => {
  assert.equal(serverOrigin("evil.example", {}), null);
  assert.equal(serverOrigin("localhost:3100", {}), "http://localhost:3100");
  assert.equal(serverOrigin("localhost:3100", { VERCEL: "1" }), null);
  assert.equal(serverOrigin("evil.example", { SITE_URL: `${O}/`, VERCEL: "1" }), O);
});

test("dates: recorded by a day, or true on a day; impossible ones are refused", () => {
  assert.deepEqual(fetchArgs({ id: "x", as_of: "2026-07-01" }), { p_id: "x", p_sys: "2026-07-01T23:59:59.999Z", p_valid: "2026-07-01T23:59:59.999Z" });
  assert.deepEqual(fetchArgs({ id: "x", as_of: "2026-07-01", as_of_mode: "valid" }), { p_id: "x", p_sys: undefined, p_valid: "2026-07-01T23:59:59.999Z" });
  assert.ok(!searchInput.safeParse({ query: "x", as_of: "2026-02-31" }).success);
  assert.ok(!changesInput.safeParse({ from: "2026-02-02", to: "2026-02-01" }).success);
});

test("search terms come from code: meaningful words, and kinds for a question about the owner", () => {
  assert.equal(searchArgs({ query: "ماذا أعرف عن الاسترجاع؟" }).p_about_owner, undefined);
  assert.ok(searchArgs({ query: "ما مهاراتي؟" }).p_about_owner?.includes("skill"));
  assert.ok(!searchInput.safeParse({ query: " " }).success);
  assert.ok(!searchInput.safeParse({ query: "x", limit: 21 }).success);
});

test("a fetched item has the shape outside tools expect, and leaves out what was not allowed", () => {
  const d = document(O, { id: "1", title: "T", content: "C", kind: "goal", certainty: "plan", valid_from: "a", valid_to: null, recorded_at: "b", related: [], contradicts: [] });
  assert.deepEqual(d, { id: "1", title: "T", text: "C", url: `${O}/ar/memories/1`, metadata: { kind: "goal", certainty: "plan", valid_from: "a", valid_to: null, recorded_at: "b" }, related: [], contradicts: [] });
});

test("word forms: possessive, prefixes and verb persons meet; only letters and digits leave", () => {
  const meets = (asked: string, written: string) => wordForms(asked).some((f) => written.startsWith(f));
  assert.ok(meets("رسالتي", "رساله"));
  assert.ok(meets("كاميرتي", "كاميرا"));
  assert.ok(meets("من يشرف عليها", "تشرف"));
  assert.ok(meets("goals", "goal"));
  assert.ok(!meets("رسالتي", "ميزانيه"));
  for (const f of wordForms("a:*|b' \\ & ('x') رسالة:* ثلاث-كلمات C++ <-> !not ٢٠٢٦")) assert.match(f, /^[\p{L}\p{N}]{3,40}$/u);
  assert.ok(wordForms("كلمة ".repeat(400) + Array.from({ length: 90 }, (_, i) => `مفردة${"ابتثجح"[i % 6]}${i}`).join(" ")).length <= 300);
});

test("a kind named in the question is asked for", () => {
  assert.deepEqual(namedKinds("ما قراري بخصوص قاعدة البيانات؟"), ["decision"]);
  assert.deepEqual(namedKinds("أفكاري"), ["idea"]);
  assert.deepEqual(namedKinds("القهوة"), []);
});

test("titles beside the results carry links too, and are absent when there are none", () => {
  assert.deepEqual(found(O, { results: [] }), { results: [] });
  assert.equal(found(O, { results: [], more: [{ id: "7", title: "T", kind: "goal" }], more_total: 1 }).more?.[0].url, `${O}/ar/memories/7`);
});
