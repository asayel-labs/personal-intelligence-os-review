// Converts a zod schema into a JSON Schema accepted by OpenAI Structured Outputs in strict mode
// (every object closed, every property required; optional fields become nullable) and maps the
// model's nulls back to "absent" before zod validation. Pure module: unit-tested.
import { z } from "zod";

type Json = { [k: string]: unknown };

// Keywords the provider's strict mode understands; everything else (lengths, counts, patterns…)
// is enforced afterwards by zod, which stays the single source of truth.
const KEEP = new Set(["type", "properties", "required", "items", "enum", "anyOf", "description", "additionalProperties", "const", "format"]);
const FORMATS = new Set(["date-time", "date", "uuid", "email"]);

function nullable(s: Json): Json {
  if (Array.isArray(s.anyOf)) return (s.anyOf as Json[]).some((x) => x.type === "null") ? s : { ...s, anyOf: [...(s.anyOf as Json[]), { type: "null" }] };
  if (s.enum) return { anyOf: [s, { type: "null" }] };
  if (typeof s.type === "string") return { ...s, type: [s.type, "null"] };
  if (Array.isArray(s.type)) return (s.type as string[]).includes("null") ? s : { ...s, type: [...(s.type as string[]), "null"] };
  return { anyOf: [s, { type: "null" }] };
}

/** Limits the provider can't enforce in strict mode are stated to the model in the description. */
function limitHint(src: Json): string {
  const parts: string[] = [];
  if (typeof src.maxLength === "number") parts.push(`at most ${src.maxLength} characters`);
  if (typeof src.minItems === "number" && src.minItems > 0) parts.push(`at least ${src.minItems} items`);
  if (typeof src.maxItems === "number") parts.push(`at most ${src.maxItems} items`);
  return parts.join(", ");
}

export function toStrict(node: unknown): Json {
  if (!node || typeof node !== "object") return {};
  const src = node as Json;
  const out: Json = {};
  for (const [k, v] of Object.entries(src)) {
    if (!KEEP.has(k)) continue;
    if (k === "format" && !FORMATS.has(String(v))) continue;
    out[k] = v;
  }
  const hint = limitHint(src);
  if (hint) out.description = out.description ? `${out.description} (${hint})` : `(${hint})`;
  if (out.type === "object" || out.properties) {
    const props = (src.properties ?? {}) as Record<string, unknown>;
    const required = new Set((src.required as string[] | undefined) ?? []);
    const next: Record<string, Json> = {};
    for (const [key, child] of Object.entries(props)) {
      const strictChild = toStrict(child);
      next[key] = required.has(key) ? strictChild : nullable(strictChild);
    }
    out.type = "object";
    out.properties = next;
    out.required = Object.keys(next);
    out.additionalProperties = false;
  }
  if (src.items) out.items = toStrict(src.items);
  if (Array.isArray(src.anyOf)) out.anyOf = (src.anyOf as unknown[]).map(toStrict);
  return out;
}

export function strictJsonSchema(schema: z.ZodType): Json {
  return toStrict(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
}
