import type { ReactNode } from "react";
import { currentKnowledge } from "./knowledge";

/**
 * Renders its children only once the account holds knowledge. An empty mind shows one empty state
 * (in HomeMind), not empty signals and an invitation to dream over nothing.
 */
export async function WhenKnowledge({ children }: { children: ReactNode }) {
  const knowledge = await currentKnowledge();
  return knowledge.length > 0 ? children : null;
}
