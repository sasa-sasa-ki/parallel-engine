import { measureText } from "./token-profiler.ts";
import { counter, record, type Coverage } from "./usage-observation.ts";

export const chatTokenCategories = ["userInput", "history", "system", "personalization", "canonical",
  "mcpDefinitions", "mcpArguments", "mcpResults", "web", "workLogs", "reasoning", "answer",
  "modelRequests", "cachedInput", "uncachedInput"] as const;
type Category = typeof chatTokenCategories[number];
type Count = { value: number | null; coverage: Coverage; basis: string | null };
const visibleCategories = chatTokenCategories.slice(0, 12).filter(key => key !== "reasoning");
const proxyMethod = "language-aware-uncalibrated-v1";

/** Locally count disjoint visible samples. Skip unseen data and usage from other sessions. */
export function profileChat(value: unknown) {
  const input = record(value);
  const categories = Object.fromEntries(chatTokenCategories.map(key => [key, {
    value: null, coverage: "unavailable", basis: null,
  }])) as Record<Category, Count>;
  let duplicateObservations = 0;
  if (input.observations !== undefined) {
    if (input.samples !== undefined || !Array.isArray(input.observations)) {
      throw new Error("provide observations or legacy samples, using disjoint text");
    }
    const seen = new Map<string, { category: Category; text: string; complete: boolean }>();
    for (const value of input.observations) {
      const { id, category, text, complete } = record(value);
      if (typeof id !== "string" || !/^[\w.-]{1,100}$/.test(id) || typeof text !== "string"
        || !visibleCategories.includes(category as Category)) throw new Error("invalid visible text observation");
      const entry = { category: category as Category, text, complete: complete === true };
      const previous = seen.get(id);
      if (previous) {
        if (previous.category !== category || previous.text !== text || previous.complete !== entry.complete) {
          throw new Error("conflicting text observation ID");
        }
        duplicateObservations++;
      } else seen.set(id, entry);
    }
    for (const { category, text, complete } of seen.values()) {
      const count = categories[category];
      count.value = (count.value ?? 0) + measureText(text).tokens;
      count.coverage = complete && count.coverage !== "partial" ? "estimated" : "partial";
      count.basis = proxyMethod;
    }
  } else {
    const samples = record(input.samples);
    for (const key of visibleCategories) {
      const sample = record(samples[key]);
      if (typeof sample.text !== "string") continue;
      const count = measureText(sample.text);
      categories[key] = { value: count.tokens, coverage: sample.complete === true ? "estimated" : "partial", basis: count.method };
    }
  }
  const requests = counter(input.observedModelRequests);
  if (requests !== null) categories.modelRequests = { value: requests, coverage: "partial", basis: "explicitly counted requests" };
  const observed = visibleCategories.reduce((sum, category) => sum + (categories[category].value ?? 0), 0);
  const available = visibleCategories.some(category => categories[category].value !== null);
  const shares = Object.fromEntries(visibleCategories.flatMap(key => {
    const count = categories[key].value;
    return observed && count !== null ? [[key, 100 * count / observed]] : [];
  }));
  return { source: "chat-visible-samples", categories, observedEstimate: available ? observed : null,
    observedSharesPct: shares, fullChatTotal: null, fullChatSharesPct: null, duplicateObservations,
    estimate: { scope: "visible-text-only", method: proxyMethod, calibrationVersion: null, ordinaryChatErrorPct: null } };
}
