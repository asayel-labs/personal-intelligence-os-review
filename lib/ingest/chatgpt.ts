import { INGEST_LIMITS } from "./limits.ts";

/**
 * ChatGPT and Claude exports → plain-text sources. Pure and dependency-free so it runs in the browser:
 * the export (conversations.json, often tens of MB) is parsed on the owner's device and never sent
 * whole to the server or to any AI. Only the conversations the owner selects are sent, one text
 * source at a time, through the normal intake path (stored without approval, anything an AI
 * later extracts from them is a proposal).
 *
 * Rules:
 * - Only the active branch is kept (current_node → root), as the owner last saw the conversation.
 * - Only user and assistant text; system, tool, hidden and non-text parts are dropped.
 * - Every message keeps its timestamp; the conversation keeps its created/updated dates.
 * - Assistant replies are excluded by default and, when included, are labelled as ChatGPT replies,
 *   never as statements by the owner.
 * - Secret-looking strings (API keys, bearer tokens) are always masked; other sensitive patterns
 *   (emails, phone numbers, card/IBAN/ID numbers, password mentions) only flag the conversation,
 *   which is then unselected by default.
 * - Dedup happens in code before anything is sent: a content hash per conversation (the server
 *   dedups again by SHA-256 of the stored text).
 */

export type Role = "user" | "assistant";
export type ChatMessage = { role: Role; text: string; time: string | null };
export type Sensitive = "email" | "phone" | "card" | "iban" | "national_id" | "password" | "secret";
/** Whose export it is. */
export type Assistant = "ChatGPT" | "Claude";
export type Conversation = {
  from: Assistant;
  id: string;
  title: string;
  created: string | null;
  updated: string | null;
  messages: ChatMessage[];
  userCount: number;
  assistantCount: number;
  sensitive: Sensitive[];
};
export type ParseResult =
  | { ok: true; conversations: Conversation[]; skipped: number }
  | { ok: false; error: "not_json" | "not_export" | "empty" };

/** Bound on the export file read in the browser (JSON.parse of larger files risks the tab). */
export const CHATGPT_MAX_BYTES = 256 * 1024 * 1024;
/** Characters per stored part; below INGEST_LIMITS.pasteChars so the header always fits. */
export const PART_CHARS = Math.min(150_000, INGEST_LIMITS.pasteChars - 10_000);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Epoch seconds (ChatGPT uses floats) → ISO-8601 UTC, or null. */
export function isoFromEpoch(v: unknown): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  const d = new Date(Math.round(v * 1000));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Text of a message's content: text parts only (images, files, audio and code-interpreter output dropped). */
function contentText(content: unknown): string {
  if (!isObj(content)) return "";
  const type = str(content.content_type);
  if (type !== "text" && type !== "multimodal_text") return "";
  const parts = Array.isArray(content.parts) ? content.parts : [];
  return parts
    .map((p) => (typeof p === "string" ? p : isObj(p) && typeof p.text === "string" ? p.text : ""))
    .filter((t) => t.trim())
    .join("\n")
    .trim();
}

function messageOf(node: unknown): ChatMessage | null {
  if (!isObj(node) || !isObj(node.message)) return null;
  const m = node.message;
  const role = isObj(m.author) ? str(m.author.role) : null;
  if (role !== "user" && role !== "assistant") return null;
  const meta = isObj(m.metadata) ? m.metadata : {};
  if (meta.is_visually_hidden_from_conversation === true) return null;
  const text = contentText(m.content);
  if (!text) return null;
  return { role, text, time: isoFromEpoch(m.create_time) };
}

/** The active branch, root first: follow parents from current_node (bounded, cycle-safe). */
function activeBranch(mapping: Obj, current: string | null): ChatMessage[] {
  let start = current && mapping[current] ? current : null;
  if (!start) {
    // No current_node: take the newest leaf.
    let best = -1;
    for (const [id, n] of Object.entries(mapping)) {
      if (!isObj(n) || (Array.isArray(n.children) && n.children.length > 0)) continue;
      const t = isObj(n.message) && typeof n.message.create_time === "number" ? n.message.create_time : 0;
      if (t >= best) [best, start] = [t, id];
    }
  }
  const out: ChatMessage[] = [];
  const seen = new Set<string>();
  for (let id = start; id && !seen.has(id) && seen.size < 100_000; ) {
    seen.add(id);
    const node = mapping[id];
    const msg = messageOf(node);
    if (msg) out.push(msg);
    id = isObj(node) ? str(node.parent) : null;
  }
  return out.reverse();
}

const SENSITIVE: [Sensitive, RegExp][] = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["iban", /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/],
  ["national_id", /(?<!\d)[12]\d{9}(?!\d)/],
  ["phone", /(?:\+|00)\d[\d ()-]{7,16}\d|(?<!\d)05\d{8}(?!\d)/],
  ["password", /password|passcode|كلمة (?:المرور|السر)|الرقم السري/i],
];
const SECRET = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b|\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g;

/** Masks secret-looking tokens; reports whether any were found. */
export function maskSecrets(text: string): { text: string; masked: boolean } {
  let masked = false;
  const out = text.replace(SECRET, () => {
    masked = true;
    return "[secret removed]";
  });
  return { text: out, masked };
}

/** Luhn checksum: long numbers (timestamps, order ids) are flagged as cards only when valid. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

const CARD = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;

export function sensitiveKinds(text: string): Sensitive[] {
  const kinds = SENSITIVE.filter(([, re]) => re.test(text)).map(([k]) => k);
  if ([...text.matchAll(CARD)].some((m) => luhnValid(m[0].replace(/[ -]/g, "")))) kinds.push("card");
  return kinds;
}

const isoFrom = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/**
 * Messages of one conversation in Claude's export. The format is not documented by Anthropic: this follows the fields
 * seen in real exports (`chat_messages`, `sender`, `content` blocks or `text`) and drops whatever it does not know.
 */
function claudeMessages(list: unknown[]): ChatMessage[] {
  const all = list.filter(isObj);
  const byId = new Map(all.flatMap((m) => (str(m.uuid) ? [[str(m.uuid)!, m] as const] : [])));
  // An edited message leaves its old branch in the file: like the other export, only the last one seen is kept.
  let use = all;
  if (all.length && all.every((m) => str(m.uuid) && str(m.parent_message_uuid))) {
    const chain: Obj[] = [];
    const seen = new Set<Obj>();
    for (let m: Obj | undefined = all[all.length - 1]; m && !seen.has(m); m = byId.get(str(m.parent_message_uuid)!)) {
      seen.add(m);
      chain.push(m);
    }
    use = chain.reverse();
  }
  return use.flatMap((m): ChatMessage[] => {
    const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : null;
    const blocks = (Array.isArray(m.content) ? m.content : []).filter((b): b is Obj => isObj(b) && b.type === "text").map((b) => str(b.text) ?? "").filter((t) => t.trim()).join("\n").trim();
    const text = blocks || (str(m.text) ?? "").trim();
    return role && text ? [{ role, text, time: isoFrom(m.created_at) }] : [];
  });
}

/** Parses the text of conversations.json, from ChatGPT or from Claude. Never throws. */
export function parseChatExport(json: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, error: "not_json" };
  }
  const list = Array.isArray(data) ? data : isObj(data) && Array.isArray(data.conversations) ? data.conversations : null;
  if (!list) return { ok: false, error: "not_export" };
  if (list.length === 0) return { ok: false, error: "empty" };
  const isClaude = (c: unknown): boolean => isObj(c) && Array.isArray(c.chat_messages);
  if (!list.some((c) => isClaude(c) || (isObj(c) && isObj(c.mapping)))) return { ok: false, error: "not_export" };

  const conversations: Conversation[] = [];
  let skipped = 0;
  list.forEach((c, i) => {
    const claude = isClaude(c);
    if (!isObj(c) || (!claude && !isObj(c.mapping))) return void skipped++;
    const raw = claude ? claudeMessages(c.chat_messages as unknown[]) : activeBranch(c.mapping as Obj, str(c.current_node));
    let secret = false;
    const messages = raw.map((m) => {
      const s = maskSecrets(m.text);
      secret ||= s.masked;
      return { ...m, text: s.text };
    });
    if (messages.length === 0) return void skipped++;
    const all = messages.map((m) => m.text).join("\n");
    const sensitive = sensitiveKinds(all);
    if (secret) sensitive.push("secret");
    conversations.push({
      from: claude ? "Claude" : "ChatGPT",
      id: str(c.conversation_id) ?? str(c.id) ?? str(c.uuid) ?? `#${i + 1}`,
      title: (str(c.title) ?? str(c.name) ?? "").trim().slice(0, 200) || `#${i + 1}`,
      created: isoFromEpoch(c.create_time) ?? isoFrom(c.created_at) ?? messages[0].time,
      updated: isoFromEpoch(c.update_time) ?? isoFrom(c.updated_at) ?? messages[messages.length - 1].time,
      messages,
      userCount: messages.filter((m) => m.role === "user").length,
      assistantCount: messages.filter((m) => m.role === "assistant").length,
      sensitive,
    });
  });
  return { ok: true, conversations, skipped };
}

/** The messages that would be stored for these options. */
export function selectedMessages(c: Conversation, includeAssistant: boolean): ChatMessage[] {
  return includeAssistant ? c.messages : c.messages.filter((m) => m.role === "user");
}

/** What the head of a stored conversation says about it: which one, how far it reached, and whether replies are in it. */
export function storedConversation(text: string): { key: string; until: string } | null {
  const m = /^Source: (ChatGPT|Claude) export \(conversations\.json\) · conversation id (.+)\n[^\n]*\nCreated: [^\n]* · Last updated: (\S+)\n(Contains only)?/.exec(text);
  return m && !Number.isNaN(Date.parse(m[3])) ? { key: `${m[1]}:${m[2]}:${m[4] ? "owner" : "all"}`, until: m[3] } : null;
}
export const conversationKey = (c: Conversation, includeAssistant: boolean) => `${c.from}:${c.id}:${includeAssistant ? "all" : "owner"}`;

/** Only what was said after the stored copy: a conversation that went on is not stored twice. */
export function since(c: Conversation, until: string | undefined): Conversation {
  if (!until) return c;
  const messages = c.messages.filter((m) => m.time !== null && Date.parse(m.time) > Date.parse(until));
  return { ...c, messages, created: messages[0]?.time ?? c.created };
}

/** Canonical form used for dedup: same stored messages → same key, whatever the title or file. */
export function dedupKey(c: Conversation, includeAssistant: boolean): string {
  return selectedMessages(c, includeAssistant)
    .map((m) => `${m.role}\u0000${m.text.replace(/\s+/g, " ").trim()}`)
    .join("\u0001");
}

/** SHA-256 hex (Web Crypto: browser and Node ≥ 20). */
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

const roleLine = (role: Role, from: Assistant) => (role === "user" ? "Owner (user message)" : `${from} reply (assistant text, not a statement by the owner)`);

function header(c: Conversation, part: number, parts: number, includeAssistant: boolean): string {
  return [
    `Source: ${c.from} export (conversations.json) · conversation id ${c.id}`,
    `Conversation: ${c.title}${parts > 1 ? ` (part ${part}/${parts})` : ""}`,
    `Created: ${c.created ?? "unknown"} · Last updated: ${c.updated ?? "unknown"}`,
    includeAssistant
      ? `Contains the owner's messages and ${c.from}'s replies. Only the owner's messages can state facts about the owner.`
      : `Contains only the owner's messages; ${c.from}'s replies were left out.`,
  ].join("\n");
}

/**
 * Formats a conversation as one or more text parts (each ≤ PART_CHARS plus a short header),
 * split at message boundaries; a single oversized message is split on its own.
 */
export function toSourceTexts(c: Conversation, includeAssistant: boolean): { title: string; text: string }[] {
  const blocks: string[] = [];
  for (const m of selectedMessages(c, includeAssistant)) {
    const head = `[${m.time ?? "time unknown"} · ${roleLine(m.role, c.from)}]\n`;
    const room = PART_CHARS - head.length;
    for (let i = 0; i < m.text.length; i += room) blocks.push(head + m.text.slice(i, i + room));
  }
  if (blocks.length === 0) return [];
  const bodies: string[] = [];
  let cur = "";
  for (const b of blocks) {
    if (cur && cur.length + 2 + b.length > PART_CHARS) {
      bodies.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n\n${b}` : b;
  }
  if (cur) bodies.push(cur);
  return bodies.map((body, i) => ({
    title: `${c.from} · ${c.title}${bodies.length > 1 ? ` (${i + 1}/${bodies.length})` : ""}`.slice(0, INGEST_LIMITS.titleChars),
    text: `${header(c, i + 1, bodies.length, includeAssistant)}\n\n${body}`,
  }));
}
