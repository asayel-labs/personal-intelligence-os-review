import "server-only";
import { cache } from "react";
import { context, knowledgeAt } from "@/lib/memory/service";

/** The account's current knowledge, read once per request (shared by the summary and the empty-mind gate). */
export const currentKnowledge = cache(async () => knowledgeAt(await context()));
