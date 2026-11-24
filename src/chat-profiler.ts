import { measureText } from "./token-profiler.ts";
import { counter, record, type Coverage } from "./usage-observation.ts";

export const chatTokenCategories = ["userInput", "history", "system", "personalization", "canonical",
  "mcpDefinitions", "mcpArguments", "mcpResults", "web", "workLogs", "reasoning", "answer",
  "modelRequests", "cachedInput", "uncachedInput"] as const;
type Category = typeof chatTokenCategories[number];
type Count = { value: number | null; coverage: Coverage; basis: string | null };

/** Locally count disjoint visible samples. Skip unseen data and usage from other sessions. */
export function profileChat(value: unknown) {
  const input = record(value);
  const categories = Object.fromEntries(chatTokenCategories.map(key => [key, {
    value: null, coverage: "unavailable", basis: null,
  }])) as Record<Category, Count>;
  const textCategories = chatTokenCategories.slice(0, 12).filter(key => key !== "reasoning");
  const samples = record(input.samples);
  for (const key of textCategories) {
    const sample = record(samples[key]);
    if (typeof sample.text !== "string") continue;
    const count = measureText(sample.text);
    categories[key] = { value: count.tokens, coverage: sample.complete === true ? "estimated" : "partial", basis: count.method };
  }
  const requests = counter(input.observedModelRequests);
  if (requests !== null) categories.modelRequests = { value: requests, coverage: "partial", basis: "explicitly counted requests" };
  const observed = textCategories.reduce((sum, category) => sum + (categories[category].value ?? 0), 0);
  const available = textCategories.some(category => categories[category].value !== null);
  const shares = Object.fromEntries(textCategories.flatMap(key => {
    const count = categories[key].value;
    return observed && count !== null ? [[key, 100 * count / observed]] : [];
  }));
  return { source: "chat-visible-samples", categories, observedEstimate: available ? observed : null,
    observedSharesPct: shares, fullChatTotal: null, fullChatSharesPct: null };
}
