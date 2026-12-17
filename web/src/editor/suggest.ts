// Two or three next changes that fit this app, read from its code. No model call.
const ideas: { text: string; missing: RegExp; needs?: RegExp }[] = [
  {
    text: "Add a search box above the list",
    missing: /type=["']search|placeholder=["'][^"']*search/i,
    needs: /<(ul|ol|table)\b|\.map\(|forEach\(/i,
  },
  {
    text: "Add a button to download the entries as CSV",
    missing: /csv|download/i,
    needs: /untl\.save|untl\.run|<form\b/i,
  },
  {
    text: "Show a small chart of the totals",
    missing: /<svg[^>]*>[\s\S]*?(rect|path)|<canvas\b|chart/i,
    needs: /count|total|votes?|score/i,
  },
  {
    text: "Let people edit or remove their own entry",
    missing: /\b(edit|remove|delete)\b/i,
    needs: /untl\.save|untl\.run/i,
  },
  {
    text: "Add a filter by status",
    missing: /<select[^>]*(status|filter)|filter by/i,
    needs: /status/i,
  },
  {
    text: "Show the newest entries first with the time they were added",
    missing: /toLocale(Time|Date)String|new Date\(/i,
    needs: /untl\.save|untl\.run|<form\b/i,
  },
  {
    text: "Make the layout easier to use on a phone",
    missing: /@media/i,
  },
  {
    text: "Add a short welcome line that says what to do first",
    missing: /<p\b/i,
  },
];

export function suggestFor(html: string | undefined, limit = 3): string[] {
  if (!html) return [];
  const out: string[] = [];
  for (const idea of ideas) {
    if (out.length >= limit) break;
    if (idea.missing.test(html)) continue;
    if (idea.needs && !idea.needs.test(html)) continue;
    out.push(idea.text);
  }
  return out;
}
