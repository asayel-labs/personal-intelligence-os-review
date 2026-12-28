import { INGEST_LIMITS } from "./limits.ts";

/**
 * Pure helpers for user-submitted material (no I/O): file-type checks by extension AND content,
 * strict UTF-8 decoding, text normalisation, titles and storage-safe names.
 * Uploaded text is untrusted data: it is never executed or rendered as HTML.
 */

export type FileType = "txt" | "md" | "pdf";
export type SourceMime = "text/plain" | "text/markdown" | "application/pdf";

export const MIME: Record<FileType, SourceMime> = { txt: "text/plain", md: "text/markdown", pdf: "application/pdf" };

export type FileCheck =
  | { ok: true; type: FileType; mime: SourceMime }
  | { ok: false; error: "empty" | "too_large" | "unsupported_type" | "not_pdf" | "binary" };

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

export function fileTypeOf(name: string): FileType | null {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim());
  const ext = m?.[1].toLowerCase();
  return ext === "txt" || ext === "md" || ext === "pdf" ? ext : null;
}

export function hasPdfMagic(bytes: Uint8Array): boolean {
  return bytes.length >= PDF_MAGIC.length && PDF_MAGIC.every((b, i) => bytes[i] === b);
}

/**
 * Validates an upload by size, extension and content. The browser's MIME type is ignored:
 * a .pdf must start with the PDF magic bytes; .txt/.md must not contain NUL bytes (binary).
 * UTF-8 validity of text files is checked separately by decodeUtf8.
 */
export function checkFile(name: string, size: number, bytes: Uint8Array): FileCheck {
  if (size <= 0 || bytes.length === 0) return { ok: false, error: "empty" };
  if (size > INGEST_LIMITS.fileBytes || bytes.length > INGEST_LIMITS.fileBytes) return { ok: false, error: "too_large" };
  const type = fileTypeOf(name);
  if (!type) return { ok: false, error: "unsupported_type" };
  if (type === "pdf") return hasPdfMagic(bytes) ? { ok: true, type, mime: MIME.pdf } : { ok: false, error: "not_pdf" };
  if (bytes.includes(0)) return { ok: false, error: "binary" };
  return { ok: true, type, mime: MIME[type] };
}

/** Strict UTF-8 decode (a leading BOM is dropped). Returns null for invalid byte sequences. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Canonical form of stored text: Unicode NFC, LF line endings, no control characters other than
 * tab and newline, no trailing spaces before newlines, trimmed. Chunk offsets refer to this form.
 */
export function normalizeText(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u{0}-\u{8}\u{B}\u{C}\u{E}-\u{1F}\u{7F}\u{FEFF}\u{2028}\u{2029}]/gu, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/** One-line, length-bounded title: control characters removed, whitespace collapsed. */
export function cleanTitle(raw: string, max: number = INGEST_LIMITS.titleChars): string {
  const s = raw.normalize("NFC").replace(/[\u{0}-\u{1F}\u{7F}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu, " ").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Title for a pasted note: its first non-empty line, shortened. */
export function titleFromText(text: string, max = 80): string {
  const line = text.split("\n").find((l) => l.trim().length > 0) ?? "";
  return cleanTitle(line.replace(/^#+\s*/, ""), max);
}

/** Display title for an uploaded file: its base name (no path), cleaned. */
export function titleFromFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  return cleanTitle(base) || "file";
}

/**
 * Storage object name: ASCII letters, digits, dot, dash and underscore only (Supabase Storage keys
 * reject many non-ASCII characters), no leading dots, ≤ 100 characters, extension preserved.
 * Arabic names therefore become "file.<ext>"; the original name is kept as the source title.
 */
export function safeStorageName(name: string, type: FileType): string {
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/\.[A-Za-z0-9]{1,8}$/, "");
  const ascii = base
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 90);
  return `${ascii || "file"}.${type}`;
}
