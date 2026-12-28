// Loads the gold set (eval/sets/v2/gaps.json) into engine input. Used by unit tests and the free evaluation.
import { readFileSync } from "node:fs";
import { replay, type Fixture } from "../evolution/replay.ts";
import type { GapInput, GapType } from "./types.ts";

type Expect = { key: string; types: GapType[] };
export type Persona = {
  key: string; heldOut?: boolean; input: GapInput; idOf: (key: string) => string; keyOf: (id: string) => string;
  gold: { high: Expect[]; medium: Expect[]; never: string[]; neverDemands: string[] };
};
type RawDemand = { at: string; source: "assistant" | "council"; text: string; cites: string[] };

const dir = new URL("../../eval/sets/v2/", import.meta.url);
const read = (f: string) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));

export function loadGold(): Persona[] {
  return (read("gaps.json").personas as { key: string; heldOut?: boolean; from?: string; fixture?: Fixture; demands: RawDemand[]; gold: Persona["gold"] }[]).map((p) => {
    const r = replay(p.fixture ?? (read(p.from!) as Fixture));
    const idOf = (k: string) => {
      const id = r.memoryIds.get(k);
      if (!id) throw new Error(`${p.key}: unknown key ${k}`);
      return id;
    };
    return {
      key: p.key, heldOut: p.heldOut, gold: p.gold, idOf, keyOf: (id) => id.slice(2),
      input: { ...r, decisions: [], demands: p.demands.map((d, i) => ({ id: `d${i}`, ...d, cites: d.cites.map(idOf) })) },
    };
  });
}
