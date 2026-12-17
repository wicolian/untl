// Text helpers for names, titles and messages that may contain emoji or other
// characters stored as UTF-16 surrogate pairs.

// Shorten text to at most `max` UTF-16 units without splitting a surrogate
// pair. A broken pair would be rejected by the server as invalid JSON.
export function clipUnits(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

// The first whole character of text (one code point), or an empty string.
export function firstGlyph(text: string): string {
  for (const ch of text) return ch;
  return "";
}

// Byte length of the UTF-8 encoding, the same measure the server uses.
export function utf8Size(text: string): number {
  return new TextEncoder().encode(text).length;
}
