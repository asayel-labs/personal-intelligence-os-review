// What disconnecting a Google service does to knowledge. Pure: decides, and touches nothing.

export type Held = {
  id: string; memoryId: string; no: number; title: string | null; content: string | null; epistemic: string;
  validFrom: string; validTo: string | null; current: boolean; retracted: boolean; redacted: boolean;
  /** The words came from the service being disconnected. */
  theirs: boolean;
};
type Text = { title: string; content: string; epistemic: string };
export type Leaving = {
  memoryId: string;
  title: string;
  /**
   * `gone`: known only through the service, deleted unless the owner keeps it as their own.
   * `back`: the owner's before the service changed it, returns to their last wording.
   * `stays`: the owner has reworded it since; only the service's versions lose their words.
   */
  what: "gone" | "back" | "stays";
  /** Versions whose words are removed. */
  erase: string[];
  /** Periods that would be left without words, and the owner's wording for them. */
  restate: ({ validFrom: string; validTo: string | null } & Text)[];
  /** The same periods in the service's words, for an item the owner decides to keep. */
  keep: ({ validFrom: string; validTo: string | null } & Text)[];
};

export function leaving(versions: Held[]): Leaving[] {
  const items = new Map<string, Held[]>();
  for (const v of versions) items.set(v.memoryId, [...(items.get(v.memoryId) ?? []), v]);
  return [...items.entries()].flatMap(([memoryId, all]): Leaving[] => {
    const theirs = all.filter((v) => v.theirs && !v.redacted);
    if (!theirs.length) return [];
    const words = (v: Held): Text => ({ title: v.title!, content: v.content!, epistemic: v.epistemic });
    const own = all.filter((v) => !v.theirs && !v.redacted && !v.retracted && v.title && v.content).sort((a, b) => b.no - a.no)[0];
    const open = theirs.filter((v) => v.current && !v.retracted && v.title && v.content).sort((a, b) => a.no - b.no);
    const at = (v: Held) => ({ validFrom: v.validFrom, validTo: v.validTo });
    return [{
      memoryId,
      title: (open.at(-1) ?? own ?? theirs.at(-1)!).title ?? "",
      what: !own ? "gone" : open.length ? "back" : "stays",
      erase: theirs.map((v) => v.id),
      restate: own ? open.map((v) => ({ ...at(v), ...words(own) })) : [],
      keep: open.map((v) => ({ ...at(v), ...words(v) })),
    }];
  });
}
