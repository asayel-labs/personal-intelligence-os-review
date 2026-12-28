// Input and cost bounds for the Knowledge Inbox (input size limits on all endpoints).
// Pure constants: shared by server code, client validation hints and unit tests.
export const INGEST_LIMITS = {
  /** Pasted text, in characters (after normalisation). */
  pasteChars: 200_000,
  /** Uploaded file, in bytes. 4 MiB (≈ 4.19 MB) keeps the whole multipart request under the 4.5 MB
   *  request-body limit of Vercel Functions, which the Server Action upload passes through.
   *  The sources.byte_size check allows up to 20 MB. */
  fileBytes: 4 * 1024 * 1024,
  /** Text extracted from a file, in characters. Larger texts are refused, never silently cut. */
  fileTextChars: 300_000,
  /** PDF pages read. */
  pdfPages: 300,
  /** Optional user-supplied title, in characters (sources.title ≤ 300). */
  titleChars: 300,
  /** Chunks embedded per provider call. */
  embedBatch: 64,
  /** Extraction: chunks per model call and calls per source (≤ 3, run in parallel). */
  extractChunksPerCall: 8,
  extractCalls: 3,
  /** Extraction: candidates kept per source after verification. */
  maxMemories: 25,
  maxLinks: 25,
  /** Existing memories offered to the extraction model as link targets. */
  existingMemories: 20,
  /** Sources listed on the Inbox screen (× ≤ 50 proposals each stays under PostgREST's 1000-row page). */
  sourcesListed: 20,
} as const;

/** Chunks analysed by extraction for one source; the rest is stored and searchable but not extracted. */
export const EXTRACT_CHUNK_CAP = INGEST_LIMITS.extractChunksPerCall * INGEST_LIMITS.extractCalls;
