// Token encryption: AES-256-GCM with a versioned key ring that exists only in the server
// environment. The database holds ciphertext; the ciphertext is bound to its connection and owner
// (additional authenticated data), so a row copied to another account cannot be opened there.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type KeyRing = { current: string; keys: ReadonlyMap<string, Buffer> };

/** TOKEN_ENC_KEYS="v1:<base64 32 bytes>,v2:…"; TOKEN_ENC_CURRENT names the one that encrypts. Null when unusable. */
export function parseKeyRing(raw: string | undefined, current: string | undefined): KeyRing | null {
  const keys = new Map<string, Buffer>();
  for (const part of (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const at = part.indexOf(":");
    const name = part.slice(0, at);
    const key = Buffer.from(part.slice(at + 1), "base64");
    if (at < 1 || !/^[A-Za-z0-9_-]{1,20}$/.test(name) || key.length !== 32 || keys.has(name)) return null;
    keys.set(name, key);
  }
  const cur = current?.trim() || (keys.size === 1 ? [...keys.keys()][0] : "");
  return keys.has(cur) ? { current: cur, keys } : null;
}

export type Sealed = { ciphertext: string; keyVersion: string };

export function seal(ring: KeyRing, plain: string, bind: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", ring.keys.get(ring.current)!, iv);
  c.setAAD(Buffer.from(bind));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return { ciphertext: Buffer.concat([iv, c.getAuthTag(), body]).toString("base64"), keyVersion: ring.current };
}

/** Null when the key is missing, the binding differs or the text was altered. */
export function open(ring: KeyRing, sealed: Sealed, bind: string): string | null {
  const key = ring.keys.get(sealed.keyVersion);
  const raw = Buffer.from(sealed.ciphertext, "base64");
  if (!key || raw.length < 29) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(bind));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export const tokenBinding = (connectionId: string, userId: string) => `pios.connection|${connectionId}|${userId}`;
