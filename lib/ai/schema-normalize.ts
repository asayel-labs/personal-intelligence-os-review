// Maps the provider's strict-mode output back onto the zod schema: a null where the schema has an
// optional (not nullable) field becomes "absent". Nulls the schema itself allows are kept.
import type { z } from "zod";

type Def = { type: string; shape?: Record<string, z.ZodType>; element?: z.ZodType; innerType?: z.ZodType; in?: z.ZodType; out?: z.ZodType; options?: z.ZodType[] };
const def = (s: z.ZodType) => (s as unknown as { _zod: { def: Def } })._zod.def;

function acceptsNull(s: z.ZodType): boolean {
  const d = def(s);
  if (d.type === "nullable" || d.type === "null" || d.type === "any" || d.type === "unknown") return true;
  if (d.type === "optional" || d.type === "default" || d.type === "prefault" || d.type === "catch" || d.type === "readonly") return acceptsNull(d.innerType!);
  if (d.type === "pipe") return def(d.in!).type === "transform" ? acceptsNull(d.out!) : acceptsNull(d.in!);
  if (d.type === "union") return (d.options ?? []).some(acceptsNull);
  return false;
}

export function normalizeNulls(schema: z.ZodType, value: unknown): unknown {
  const d = def(schema);
  switch (d.type) {
    case "optional":
      if (value === null && !acceptsNull(d.innerType!)) return undefined;
      return normalizeNulls(d.innerType!, value);
    case "nullable":
      return value === null ? null : normalizeNulls(d.innerType!, value);
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
      if (value === null && !acceptsNull(d.innerType!)) return undefined;
      return normalizeNulls(d.innerType!, value);
    case "pipe":
      // z.preprocess(fn, schema) is pipe(transform, schema): normalise for the target schema.
      return normalizeNulls(def(d.in!).type === "transform" ? d.out! : d.in!, value);
    case "array":
      return Array.isArray(value) ? value.map((v) => normalizeNulls(d.element!, v)) : value;
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        const child = d.shape?.[k];
        const next = child ? normalizeNulls(child, v) : v;
        if (next !== undefined) out[k] = next;
      }
      return out;
    }
    default:
      return value;
  }
}
