// The app as one `.untl.html` file. Same rules and refusals as src/appfile.rs.

export type Theme = {
  accent: string;
  background: string;
  surface: string;
  text: string;
  radius: number;
  font: "system" | "serif" | "mono" | "rounded";
};

export type Assistant = {
  name: string;
  instruction: string;
  suggestions?: string[];
  actions: boolean;
};

export type Embed = { origins: string[] };

export type AppFile = {
  title: string;
  html: string;
  server: string;
  steps: unknown[];
  aiLimit: number;
  theme: Theme | null;
  assistant: Assistant | null;
  embed: Embed | null;
  /** Feeds the host fills by itself (github.pulls, github.issues, postgres.query, http.fetch, jira.issues). */
  feeds?: unknown[];
  /** Write actions the owner allows (github.review, github.comment, slack.post, postgres.write, http.send, jira.create, jira.comment, jira.transition). */
  actions?: unknown[];
  /** Typed app tables declared in the settings block. */
  tables?: Record<string, unknown>;
  /** Server functions declared in the settings block. */
  functions?: Record<string, unknown>;
};

export const MAX_FILE_BYTES = 345000;
export const MAX_TITLE = 120;
export const MAX_MESSAGE = 120;
const FONTS = ["system", "serif", "mono", "rounded"] as const;
const AI_LIMITS = [50, 200, 1000];
export const APP_OPEN = '<script type="application/json" id="untl-app">';
export const SERVER_OPEN = '<script type="text/plain" id="untl-server">';
const STEPS_OPEN = '<script type="application/json" id="untl-steps">';

export class AppFileError extends Error {}

function fail(message: string): never {
  throw new AppFileError(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function checkKeys(
  value: Record<string, unknown>,
  key: string,
  allowed: string[],
) {
  for (const name of Object.keys(value))
    if (!allowed.includes(name))
      fail(
        `Unknown key "${key}.${name}". Allowed keys: ${allowed.join(", ")}.`,
      );
}

function colour(value: unknown, key: string): string {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value))
    fail(`${key} must be a #rrggbb colour, for example "#1c5a43".`);
  return value.toLowerCase();
}

function parseTheme(value: unknown): Theme {
  if (!isObject(value))
    fail(
      "theme must be an object with these keys: accent, background, surface, text, radius, font.",
    );
  checkKeys(value, "theme", [
    "accent",
    "background",
    "surface",
    "text",
    "radius",
    "font",
  ]);
  const theme: Theme = {
    accent: "#1c5a43",
    background: "#ffffff",
    surface: "#ffffff",
    text: "#1b1a17",
    radius: 12,
    font: "system",
  };
  if (value.accent !== undefined)
    theme.accent = colour(value.accent, "theme.accent");
  if (value.background !== undefined)
    theme.background = colour(value.background, "theme.background");
  if (value.surface !== undefined)
    theme.surface = colour(value.surface, "theme.surface");
  if (value.text !== undefined) theme.text = colour(value.text, "theme.text");
  if (value.radius !== undefined) {
    const n = value.radius;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 24)
      fail("theme.radius must be a whole number from 0 to 24.");
    theme.radius = n;
  }
  if (value.font !== undefined) {
    if (typeof value.font !== "string" || !FONTS.includes(value.font as never))
      fail(`theme.font must be one of: ${FONTS.join(", ")}.`);
    theme.font = value.font as Theme["font"];
  }
  return theme;
}

function parseAssistant(value: unknown): Assistant {
  if (!isObject(value))
    fail(
      "assistant must be an object with these keys: name, instruction, suggestions, actions.",
    );
  checkKeys(value, "assistant", [
    "name",
    "instruction",
    "suggestions",
    "actions",
  ]);
  if (
    typeof value.name !== "string" ||
    !value.name.trim() ||
    Array.from(value.name.trim()).length > 60
  )
    fail("assistant.name must be 1 to 60 characters of plain text.");
  if (
    typeof value.instruction !== "string" ||
    Array.from(value.instruction.trim()).length > 1200
  )
    fail("assistant.instruction must be at most 1200 characters.");
  const suggestions: string[] = [];
  if (value.suggestions !== undefined) {
    if (!Array.isArray(value.suggestions))
      fail("assistant.suggestions must be a list of up to 4 questions.");
    if (value.suggestions.length > 4)
      fail("assistant.suggestions allows at most 4 questions.");
    for (const item of value.suggestions) {
      if (
        typeof item !== "string" ||
        !item.trim() ||
        Array.from(item.trim()).length > 80
      )
        fail("assistant.suggestions items must be 1 to 80 characters.");
      suggestions.push(item.trim());
    }
  }
  let actions = false;
  if (value.actions !== undefined) {
    if (typeof value.actions !== "boolean")
      fail("assistant.actions must be true or false.");
    actions = value.actions;
  }
  return {
    name: value.name.trim(),
    instruction: value.instruction.trim(),
    ...(suggestions.length ? { suggestions } : {}),
    actions,
  };
}

function validOrigin(text: string): boolean {
  if (
    /^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/.test(text) &&
    Number(text.split(":")[2]) > 0 &&
    Number(text.split(":")[2]) <= 65535
  )
    return true;
  if (!text.startsWith("https://")) return false;
  const host = text.slice(8);
  if (!host || host.length > 200 || host.endsWith("/")) return false;
  if (/[/?#@]/.test(host)) return false;
  if (host.startsWith("-") || host.endsWith("-") || host.includes(".."))
    return false;
  if (!/^[A-Za-z0-9.:-]+$/.test(host)) return false;
  const name = host.split(":")[0] || "";
  return name.includes(".") && !name.startsWith(".") && !name.endsWith(".");
}

function parseEmbed(value: unknown): Embed {
  if (!isObject(value))
    fail("embed must be an object with these keys: origins.");
  checkKeys(value, "embed", ["origins"]);
  if (!Array.isArray(value.origins))
    fail("embed.origins must be a list of up to 5 https origins.");
  if (value.origins.length > 5)
    fail("embed.origins allows at most 5 origins.");
  const origins: string[] = [];
  for (const item of value.origins) {
    if (typeof item !== "string")
      fail(
        'embed.origins items must be exact https origins, for example "https://example.com".',
      );
    if (!validOrigin(item))
      fail(
        `embed.origins item "${Array.from(item).slice(0, 80).join("")}" must be an exact https origin, for example "https://example.com". Local http origins need a port.`,
      );
    if (!origins.includes(item)) origins.push(item);
  }
  return { origins };
}

function takeBlock(text: string, open: string): [string, string] | null {
  const start = text.indexOf(open);
  if (start < 0) return null;
  const after = start + open.length;
  const end = text.indexOf("</script>", after);
  if (end < 0) return null;
  let before = start;
  let rest = end + "</script>".length;
  // The settings block adds exactly one newline when it is written. Remove that
  // one, so the page comes back byte for byte: component views and stock counts
  // are recognised by their exact text.
  if (open === APP_OPEN && text.slice(0, start).endsWith(">\n")) before = start - 1;
  if (open === APP_OPEN && start === 0 && text[rest] === "\n") rest += 1;
  return [
    text.slice(0, before) + text.slice(rest),
    text.slice(after, end),
  ];
}

function docTitle(html: string): string {
  const lower = html.toLowerCase();
  const start = lower.indexOf("<title");
  if (start < 0) return "Untitled app";
  const gt = lower.indexOf(">", start);
  if (gt < 0) return "Untitled app";
  const bodyStart = gt + 1;
  const end = lower.indexOf("</title>", bodyStart);
  if (end < 0) return "Untitled app";
  const text = Array.from(html.slice(bodyStart, end).trim())
    .slice(0, MAX_TITLE)
    .join("");
  return text || "Untitled app";
}

function validateSteps(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) fail("steps must be a list of 1 to 4 steps.");
  if (value.length > 4) fail("steps allows at most 4 steps.");
  return value;
}

// The server checks feeds and actions fully; here only their shape and count.
function validateList(value: unknown, key: string, max: number): unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) fail(`${key} must be a list of at most ${max}.`);
  if (value.length > max) fail(`${key} allows at most ${max}.`);
  for (const item of value)
    if (!isObject(item)) fail(`Each item in ${key} must be an object.`);
  return value;
}

/** Older apps kept their steps in their own tag. The settings block wins. */
function takeOldSteps(html: string): { html: string; steps: unknown[] } {
  let page = html;
  let steps: unknown[] = [];
  for (;;) {
    const found = takeBlock(page, STEPS_OPEN);
    if (!found) return { html: page, steps };
    page = found[0];
    try {
      steps = validateSteps(JSON.parse(found[1]));
    } catch {
      // A broken steps tag is dropped.
    }
  }
}

export function parseAppFile(text: string): AppFile {
  if (new TextEncoder().encode(text).length > MAX_FILE_BYTES)
    fail(
      `The app file is ${Math.floor(new TextEncoder().encode(text).length / 1024)} KB. Keep it under 345 KB.`,
    );
  let html = text;
  let server = "";
  const serverBlock = takeBlock(html, SERVER_OPEN);
  if (serverBlock) {
    html = serverBlock[0];
    server = serverBlock[1]
      .replace(/^\n/, "")
      .replace(/\n$/, "")
      .replaceAll("<\\/script", "</script");
  }
  const old = takeOldSteps(html);
  html = old.html;
  const appBlock = takeBlock(html, APP_OPEN);
  if (!appBlock)
    return {
      title: docTitle(html),
      html,
      server,
      steps: old.steps,
      aiLimit: 200,
      theme: null,
      assistant: null,
      embed: null,
    };
  html = appBlock[0];
  let value: unknown;
  try {
    value = JSON.parse(appBlock[1]);
  } catch {
    fail(
      "The untl-app block must be valid JSON with 2-space indentation.",
    );
  }
  if (!isObject(value))
    fail(
      "The untl-app block must be a JSON object with untl and title.",
    );
  const allowed = [
    "untl",
    "title",
    "theme",
    "steps",
    "aiLimit",
    "assistant",
    "embed",
    "feeds",
    "actions",
    "tables",
    "functions",
  ];
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      fail(
        `Unknown key "${key}" in the untl-app block. Allowed keys: ${allowed.join(", ")}.`,
      );
  if (value.untl === undefined) fail("untl is required and must be 1.");
  if (value.untl !== 1) fail("untl must be 1.");
  if (
    typeof value.title !== "string" ||
    !value.title.trim() ||
    Array.from(value.title.trim()).length > MAX_TITLE
  )
    fail("title must be 1 to 120 characters of plain text.");
  const theme =
    value.theme === undefined || value.theme === null
      ? null
      : parseTheme(value.theme);
  const steps = validateSteps(value.steps);
  let aiLimit = 200;
  if (value.aiLimit !== undefined && value.aiLimit !== null) {
    if (
      typeof value.aiLimit !== "number" ||
      !AI_LIMITS.includes(value.aiLimit)
    )
      fail("aiLimit must be one of: 50, 200, 1000.");
    aiLimit = value.aiLimit;
  }
  const assistant =
    value.assistant === undefined || value.assistant === null
      ? null
      : parseAssistant(value.assistant);
  const embed =
    value.embed === undefined || value.embed === null
      ? null
      : parseEmbed(value.embed);
  const feeds = validateList(value.feeds, "feeds", 3);
  const actions = validateList(value.actions, "actions", 4);
  const tables =
    value.tables === undefined || value.tables === null
      ? undefined
      : isObject(value.tables)
        ? value.tables
        : fail("tables must be an object of table names with columns and indexes.");
  const functions =
    value.functions === undefined || value.functions === null
      ? undefined
      : isObject(value.functions)
        ? value.functions
        : fail("functions must be an object of function names.");
  return {
    title: value.title.trim(),
    html,
    server,
    steps,
    aiLimit,
    theme,
    assistant,
    embed,
    ...(feeds.length ? { feeds } : {}),
    ...(actions.length ? { actions } : {}),
    ...(tables ? { tables } : {}),
    ...(functions ? { functions } : {}),
  };
}

function insertAfterHead(html: string, block: string): string {
  const lower = html.toLowerCase();
  const start = lower.indexOf("<head");
  if (start >= 0) {
    const gt = lower.indexOf(">", start);
    if (gt >= 0) {
      const at = gt + 1;
      return html.slice(0, at) + "\n" + block + html.slice(at);
    }
  }
  const doctype = lower.indexOf("<!doctype html>");
  if (doctype >= 0) {
    const at = doctype + "<!doctype html>".length;
    return html.slice(0, at) + "\n" + block + html.slice(at);
  }
  return block + "\n" + html;
}

function insertBeforeBodyEnd(html: string, block: string): string {
  const lower = html.toLowerCase();
  let end = lower.lastIndexOf("</body>");
  if (end < 0) end = lower.lastIndexOf("</html>");
  if (end >= 0) return html.slice(0, end) + block + html.slice(end);
  return html + block;
}

export function writeAppFile(parts: AppFile): string {
  const settings: Record<string, unknown> = {
    untl: 1,
    title: parts.title,
  };
  if (parts.theme) settings.theme = parts.theme;
  settings.steps = parts.steps;
  settings.aiLimit = parts.aiLimit;
  if (parts.assistant) settings.assistant = parts.assistant;
  if (parts.embed) settings.embed = parts.embed;
  // Old files stay the same: the new keys appear only when used.
  if (parts.feeds?.length) settings.feeds = parts.feeds;
  if (parts.actions?.length) settings.actions = parts.actions;
  if (parts.tables && Object.keys(parts.tables).length) settings.tables = parts.tables;
  if (parts.functions && Object.keys(parts.functions).length)
    settings.functions = parts.functions;
  const pretty = JSON.stringify(settings, null, 2)
    .replace(/<\/script/gi, "<\\/script");
  const block = `${APP_OPEN}\n${pretty}\n</script>`;
  let html = insertAfterHead(parts.html, block);
  if (parts.server) {
    const escaped = parts.server.replace(/<\/script/gi, "<\\/script");
    html = insertBeforeBodyEnd(
      html,
      `${SERVER_OPEN}\n${escaped}\n</script>`,
    );
  }
  return html;
}

export function stripBlocks(html: string): string {
  let text = html;
  for (const open of [APP_OPEN, SERVER_OPEN, STEPS_OPEN]) {
    for (;;) {
      const found = takeBlock(text, open);
      if (!found) break;
      text = found[0];
    }
  }
  return text;
}

export function fileFromParts(parts: {
  title: string;
  html: string;
  server?: string;
  steps?: unknown[];
  aiLimit?: number;
  theme?: Theme | null;
  assistant?: Assistant | null;
  embed?: Embed | null;
  feeds?: unknown[];
  actions?: unknown[];
  tables?: Record<string, unknown>;
  functions?: Record<string, unknown>;
}): string {
  return writeAppFile({
    title: parts.title,
    html: stripBlocks(parts.html),
    server: parts.server ?? "",
    steps: parts.steps?.length ? parts.steps : takeOldSteps(parts.html).steps,
    aiLimit: parts.aiLimit ?? 200,
    theme: parts.theme ?? null,
    assistant: parts.assistant ?? null,
    embed: parts.embed ?? null,
    feeds: parts.feeds ?? [],
    actions: parts.actions ?? [],
    tables: parts.tables,
    functions: parts.functions,
  });
}

/** The colours a page shows with no theme: the fallbacks in its own CSS. */
export function pageTheme(html: string): { theme: Theme; used: boolean } {
  const fallback = (name: string) =>
    new RegExp("var\\(\\s*--untl-" + name + "\\s*,\\s*([^)]+)\\)").exec(html)?.[1].trim();
  const colour = (name: string, plain: string) => {
    const found = fallback(name)?.toLowerCase() ?? "";
    if (/^#[0-9a-f]{6}$/.test(found)) return found;
    if (/^#[0-9a-f]{3}$/.test(found)) return found.replace(/[0-9a-f]/g, "$&$&");
    return plain;
  };
  const radius = Number.parseInt(fallback("radius") ?? "", 10);
  return {
    theme: {
      accent: colour("accent", "#1c5a43"),
      background: colour("background", "#ffffff"),
      surface: colour("surface", "#ffffff"),
      text: colour("text", "#1b1a17"),
      radius: radius >= 0 && radius <= 24 ? radius : 12,
      font: "system",
    },
    used: html.includes("--untl-"),
  };
}

export function themeCss(theme: Theme): string {
  const fonts: Record<Theme["font"], string> = {
    system:
      "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    serif: "Georgia, 'Times New Roman', serif",
    mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    rounded:
      "ui-rounded, 'SF Pro Rounded', 'Nunito', 'Segoe UI', system-ui, sans-serif",
  };
  return `:root{--untl-accent:${theme.accent};--untl-background:${theme.background};--untl-surface:${theme.surface};--untl-text:${theme.text};--untl-radius:${theme.radius}px;--untl-font:${fonts[theme.font]}}`;
}

export function readTheme(html: string): Theme | null {
  try {
    return parseAppFile(html).theme;
  } catch {
    return null;
  }
}
