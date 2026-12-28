// Is a model's rewrite made only of what the owner wrote? Pure, so the rule is unit-tested.
import { statedDates } from "../ai/dates.ts";
import { coverage, numbers, tokens } from "../evolution/text.ts";

export function checkShape(out: { title: string; content: string }, item: { title: string; content: string }, answer: string): boolean {
  const title = out.title.trim();
  const content = out.content.trim();
  if (!title || !content || title.length > 300 || content.length > 4000) return false;
  const given = `${item.title}\n${item.content}\n${answer}`;
  const known = numbers(given);
  if ([...numbers(`${title}\n${content}`)].some((x) => !known.has(x))) return false; // no new number or year
  const dates = new Set(statedDates([given]));
  if (statedDates([title, content]).some((d) => !dates.has(d))) return false;
  if (coverage(tokens(`${title} ${content}`), tokens(given)) < 0.8) return false; // no new substance
  return coverage(tokens(answer), tokens(content)) >= 0.5; // and the answer is really in it
}
