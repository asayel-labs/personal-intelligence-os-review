import { overview } from "@/lib/connectors/service";
import { context } from "@/lib/memory/service";
import { AutoSync } from "./AutoSync";

/** Home shows nothing new here: new items appear in the line that already counts what waits for review. */
export async function HomeStreams() {
  const data = await overview(await context()).catch(() => null);
  const due = data?.streams.filter((s) => s.due).map((s) => s.id) ?? [];
  return due.length || data?.sent ? <AutoSync ids={due} sent={data?.sent ?? false} /> : null;
}
