import "server-only";
import { INGEST_LIMITS } from "./limits";

export type PdfText =
  | { ok: true; text: string; pages: number }
  | { ok: false; error: "pdf_unreadable" | "pdf_encrypted" | "pdf_too_many_pages" };

/**
 * Text extraction with unpdf: the serverless PDF.js build, in memory, no rendering,
 * no scripts, no network, no native code. Pages are joined with a blank line.
 * A scanned PDF yields (almost) no text; the caller reports that honestly (no OCR, by scope).
 */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  const { getDocumentProxy, extractText } = await import("unpdf");
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0, stopAtErrors: false });
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return { ok: false, error: name === "PasswordException" ? "pdf_encrypted" : "pdf_unreadable" };
  }
  try {
    if (doc.numPages > INGEST_LIMITS.pdfPages) return { ok: false, error: "pdf_too_many_pages" };
    const { text, totalPages } = await extractText(doc, { mergePages: false });
    return { ok: true, text: text.join("\n\n"), pages: totalPages };
  } catch {
    return { ok: false, error: "pdf_unreadable" };
  } finally {
    await doc.loadingTask.destroy().catch(() => undefined);
  }
}
