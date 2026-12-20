// Spot a brand import request in the builder chat, such as "use acme.com's
// brand" or "import branding from https://acme.com". Returns the address to
// read, or null when the message is an ordinary app request.
const BRAND_WORDS =
  /\b(brand|branding|logo|colou?rs?|fonts?|typeface|palette|style guide|look and feel|re-?theme|theme it)\b/i;
const FILE_EXT =
  /\.(pdf|txt|md|png|jpe?g|svg|webp|gif|html?|css|js|ts|tsx|json|zip)$/i;

export function brandDomainFromPrompt(text: string): string | null {
  const value = text.trim();
  if (!value || !BRAND_WORDS.test(value)) return null;
  const url = /https?:\/\/[^\s"'<>]+/i.exec(value)?.[0];
  const token = url ?? /\b((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"'<>]*)?)/i.exec(value)?.[1];
  if (!token) return null;
  const cleaned = token.replace(/[.,;:!?)\]}]+$/, "");
  const host = cleaned.replace(/^https?:\/\//i, "").split("/")[0];
  if (!host || FILE_EXT.test(host)) return null;
  return cleaned;
}
