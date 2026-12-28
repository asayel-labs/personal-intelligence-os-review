import type { GraphEdge, GraphNode } from "@/lib/graph/model";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";

export type BrainLabels = DictionaryShape["brain"];
/** A graph node plus dates preformatted on the server (no locale/ICU drift between server and browser). */
export type BrainNode = GraphNode & { validFromLabel: string; validToLabel: string | null; recordedLabel: string; /** The title as it was recorded, when the shown one is shorter. */ recordedTitle?: string; /** Kept away from AI; unknown when absent. */ private?: boolean };
export type BrainModel = { nodes: BrainNode[]; edges: GraphEdge[]; total: number; width: number; height: number };

/** Label for an enum value; falls back to the raw value if the dictionary has no entry. */
export function labelOf(map: Record<string, string>, key: string): string {
  return map[key] ?? key;
}
