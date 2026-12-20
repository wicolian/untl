import type { Receipt } from "./v2types";

const names: Record<string, string> = {
  nexus: "Nexus Auto",
  openrouter: "OpenRouter",
  gemini: "Google Gemini",
  anthropic: "Anthropic",
  openai: "OpenAI",
  vercel: "Vercel AI Gateway",
  fireworks: "Fireworks",
};

export function providerLabel(provider: string) {
  return names[provider] ?? provider;
}

export function formatCost(cost: number) {
  if (!(cost > 0)) return "$0.00";
  const digits = Math.min(12, Math.max(4, Math.ceil(-Math.log10(cost)) + 2));
  const fixed = cost.toFixed(digits);
  const [whole, fraction] = fixed.split(".");
  const trimmed = fraction.replace(/0+$/, "").padEnd(2, "0");
  return `$${whole}.${trimmed}`;
}

export function receiptModel(source: string, model: string) {
  return source === "nexus" && model === "auto" ? "Unknown model" : model;
}

export function receiptLine(r: Receipt) {
  const head =
    r.source === "nexus"
      ? "Nexus Auto"
      : r.source === "byok"
        ? `Your ${providerLabel(r.provider)} key`
        : `Operator ${providerLabel(r.provider)} key`;
  const cost = r.costUsd != null ? ` · ${formatCost(r.costUsd)}` : "";
  const replies = r.priorModels?.length
    ? ` · ${r.priorModels.length + 1} replies`
    : "";
  const external = r.externalCalls ? ` · ${r.externalCalls} external call${r.externalCalls === 1 ? "" : "s"}` : "";
  const unit = replies ? "reported tokens" : "tokens";
  return `${head} → ${receiptModel(r.source, r.model)}${replies} · ${r.tokens.toLocaleString("en-US")} ${unit} · ${(r.ms / 1000).toFixed(1)} s${cost}${external}`;
}
