// Next changes that fit the app, read from its code and initial request. No model call.
const ideas: { text: string; missing: RegExp; needs?: RegExp }[] = [
  {
    text: "Add a search box above the list",
    missing: /type=["']search|placeholder=["'][^"']*search/i,
    needs: /<(ul|ol|table)\b|\.map\(|forEach\(/i,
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

const gameIntent = (text: string) =>
  /\b(?:games?|3d|voxel|webgl|three\.js|wasd|platformer|first[- ]person)\b/i.test(text);

export function suggestFor(html: string | undefined, limit?: number, request = ""): string[] {
  if (!html) return [];
  if (gameIntent(request) || /\bTHREE\.|\/vendor\/three@|requestPointerLock|WebGLRenderer|gameOver/i.test(html))
    return [
      "Tune the controls for keyboard and touch",
      "Add another level",
      "Fix the starting view",
      "Make the game run faster",
    ].slice(0, limit ?? 4);
  const out: string[] = [];
  for (const idea of ideas) {
    if (out.length >= (limit ?? 3)) break;
    if (idea.missing.test(html)) continue;
    if (idea.needs && !idea.needs.test(html)) continue;
    out.push(idea.text);
  }
  return out;
}
