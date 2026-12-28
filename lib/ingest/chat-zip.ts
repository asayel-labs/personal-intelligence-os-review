// The export of ChatGPT and of Claude is a ZIP. Only the conversation files inside it are opened, on the owner's
// device, with the platform's own decompressor (no dependency). Browser and Node ≥ 20.
const WANTED = /(^|\/)conversations(-\d+)?\.json$/i;

const part = (name: string) => Number(/-(\d+)\.json$/i.exec(name)?.[1] ?? 0);

/** Text of the conversation files in a ZIP; null when it is not one, or when they would exceed `max` bytes. */
export async function conversationFiles(file: Blob, max: number): Promise<string[] | null> {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65_557)).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return null;
  const size = tail.getUint32(end + 12, true);
  const at = tail.getUint32(end + 16, true);
  if (at === 0xffffffff || at + size > file.size) return null; // ZIP64: larger than anything accepted here
  const dir = new DataView(await file.slice(at, at + size).arrayBuffer());
  const out: { name: string; text: string }[] = [];
  let left = max;
  for (let p = 0; p + 46 <= dir.byteLength && dir.getUint32(p, true) === 0x02014b50; ) {
    const [method, packed, nameLen] = [dir.getUint16(p + 10, true), dir.getUint32(p + 20, true), dir.getUint16(p + 28, true)];
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, Math.min(nameLen, dir.byteLength - p - 46)));
    if (WANTED.test(name)) {
      const local = dir.getUint32(p + 42, true);
      const head = new DataView(await file.slice(local, local + 30).arrayBuffer());
      if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50 || (method !== 0 && method !== 8)) return null;
      const start = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      const raw = file.slice(start, start + packed).stream() as ReadableStream<Uint8Array<ArrayBuffer>>;
      const reader = (method === 8 ? raw.pipeThrough(new DecompressionStream("deflate-raw")) : raw).getReader();
      const decoder = new TextDecoder();
      let text = "";
      // The sizes written in a ZIP can lie: what is counted is what actually comes out.
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        left -= r.value.byteLength;
        if (left < 0) {
          await reader.cancel();
          return null;
        }
        text += decoder.decode(r.value, { stream: true });
      }
      out.push({ name, text: text + decoder.decode() });
    }
    p += 46 + nameLen + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  return out.sort((a, b) => part(a.name) - part(b.name)).map((x) => x.text);
}
