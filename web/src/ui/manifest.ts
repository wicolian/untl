import type { DataRow, Snapshot } from "../v2types";

export type Spec = {
  version: "untl/ui-v1";
  title: string;
  subtitle: string;
  source: string;
  key: string;
  label: string;
  fields: string[];
  blocks: ("summary" | "compare" | "review" | "table")[];
  theme: "forest" | "ink" | "cobalt";
};

const BLOCKS = ["summary", "compare", "review", "table"] as const;
const THEMES = ["forest", "ink", "cobalt"] as const;
const SPEC_KEYS = [
  "version",
  "title",
  "subtitle",
  "source",
  "key",
  "label",
  "fields",
  "blocks",
  "theme",
] as const;
const RESERVED = new Set([
  "then",
  "constructor",
  "prototype",
  "__proto__",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const PREFIX =
  '<!doctype html><html><body><script type="application/json" id="untl-ui-v1">';
const SUFFIX = "</script></body></html>";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function checkIdent(name: unknown, where: string, max: number): string {
  if (typeof name !== "string") throw new Error(`${where} must be a string`);
  if (name.length === 0) throw new Error(`${where} must not be empty`);
  if (name !== name.trim())
    throw new Error(`${where} must not have leading or trailing whitespace`);
  if (CONTROL.test(name))
    throw new Error(`${where} must not contain control characters`);
  if (name.length > max)
    throw new Error(`${where} must be at most ${max} characters`);
  if (name.startsWith("__"))
    throw new Error(`${where} must not start with "__"`);
  if (RESERVED.has(name))
    throw new Error(`${where} must not use reserved name "${name}"`);
  return name;
}

function checkText(value: unknown, where: string, max: number): string {
  if (typeof value !== "string") throw new Error(`${where} must be a string`);
  if (value.length === 0) throw new Error(`${where} must not be empty`);
  if (value !== value.trim())
    throw new Error(`${where} must not have leading or trailing whitespace`);
  if (CONTROL.test(value))
    throw new Error(`${where} must not contain control characters`);
  if (value.length > max)
    throw new Error(`${where} must be at most ${max} characters`);
  return value;
}

function checkFields(value: unknown, where: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be an array`);
  if (value.length < 1 || value.length > 8)
    throw new Error(`${where} must have 1 to 8 entries`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const f = checkIdent(value[i], `${where}[${i}]`, 256);
    if (seen.has(f))
      throw new Error(`${where} contains duplicate field "${f}"`);
    seen.add(f);
    out.push(f);
  }
  return out;
}

export function checkBlocks(value: unknown): Spec["blocks"] {
  if (!Array.isArray(value)) throw new Error("blocks must be an array");
  if (value.length < 1 || value.length > 4)
    throw new Error("blocks must have 1 to 4 entries");
  const seen = new Set<string>();
  const out: Spec["blocks"] = [];
  for (let i = 0; i < value.length; i++) {
    const b = value[i];
    if (typeof b !== "string" || !(BLOCKS as readonly string[]).includes(b)) {
      throw new Error(`blocks[${i}] must be one of ${BLOCKS.join(", ")}`);
    }
    if (seen.has(b)) throw new Error(`blocks contains duplicate "${b}"`);
    seen.add(b);
    out.push(b as Spec["blocks"][number]);
  }
  return out;
}

function checkKeys(input: Record<string, unknown>): void {
  const keys = Object.keys(input);
  for (const k of keys) {
    if (!(SPEC_KEYS as readonly string[]).includes(k)) {
      throw new Error(`unexpected field "${k}" in spec`);
    }
  }
  for (const k of SPEC_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, k)) {
      throw new Error(`missing field "${k}" in spec`);
    }
  }
  if (keys.length !== SPEC_KEYS.length)
    throw new Error("spec has unexpected extra fields");
}

export function checkTheme(theme: unknown): Spec["theme"] {
  if (
    typeof theme !== "string" ||
    !(THEMES as readonly string[]).includes(theme)
  ) {
    throw new Error(`theme must be one of ${THEMES.join(", ")}`);
  }
  return theme as Spec["theme"];
}

export function parseSpec(input: unknown): Spec {
  if (!isPlainObject(input)) throw new Error("spec must be a plain object");
  checkKeys(input);
  if (input.version !== "untl/ui-v1")
    throw new Error('version must be "untl/ui-v1"');
  const title = checkText(input.title, "title", 80);
  const subtitle = checkText(input.subtitle, "subtitle", 180);
  const source = checkIdent(input.source, "source", 256);
  const key = checkIdent(input.key, "key", 256);
  const label = checkIdent(input.label, "label", 256);
  const fields = checkFields(input.fields, "fields");
  const blocks = checkBlocks(input.blocks);
  const theme = checkTheme(input.theme);
  if (!fields.includes(key))
    throw new Error(`key "${key}" must be one of fields`);
  if (!fields.includes(label))
    throw new Error(`label "${label}" must be one of fields`);
  return {
    version: "untl/ui-v1",
    title,
    subtitle,
    source,
    key,
    label,
    fields,
    blocks,
    theme,
  };
}

function hasOwn(obj: object, prop: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, prop);
}

function safeKeyValue(v: unknown): string | number | null {
  if (typeof v === "string") {
    if (v.trim().length === 0) return null;
    return v;
  }
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  return null;
}

export function bindSpec(s: Spec, scope: Snapshot): DataRow[] {
  if (!isPlainObject(scope) || !isPlainObject(scope.data)) {
    throw new Error("scope must provide a data map");
  }
  if (!hasOwn(scope.data, s.source)) {
    throw new Error(`source "${s.source}" is missing from selected data`);
  }
  const rows = scope.data[s.source];
  if (Array.isArray(rows) && !rows.length)
    throw Error("This view needs at least one assigned record.");
  if (!Array.isArray(rows))
    throw new Error(`source "${s.source}" is not a row list`);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!isPlainObject(row))
      throw new Error(`row ${r} of "${s.source}" is not an object`);
    for (const f of s.fields) {
      if (!hasOwn(row, f)) {
        throw new Error(`field "${f}" is missing in row ${r} of "${s.source}"`);
      }
    }
  }
  if (s.blocks.includes("review")) {
    const seen = new Set<string>();
    for (let r = 0; r < rows.length; r++) {
      const kv = safeKeyValue((rows[r] as DataRow)[s.key]);
      if (kv === null) {
        throw new Error(
          `review key "${s.key}" in row ${r} must be a nonblank string or safe integer`,
        );
      }
      const token = String(kv);
      if (seen.has(token)) {
        throw new Error(`review key "${s.key}" in row ${r} is not unique`);
      }
      seen.add(token);
    }
  }
  const out: DataRow[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as DataRow;
    const copy: DataRow = {};
    for (const f of s.fields) {
      copy[f] = row[f];
    }
    out.push(copy);
  }
  return out;
}

function escapeForScript(json: string): string {
  return json
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function packSpec(s: Spec): string {
  const valid = parseSpec(s);
  const payload = escapeForScript(JSON.stringify(valid));
  return `${PREFIX}${payload}${SUFFIX}`;
}

export function unpackSpec(html: string): Spec | null {
  if (typeof html !== "string") throw new Error("html must be a string");
  const trimmed = html.trim();
  if (!trimmed.startsWith("<!doctype html>")) return null;
  if (!trimmed.startsWith(PREFIX) || !trimmed.endsWith(SUFFIX)) return null;
  const body = trimmed.slice(PREFIX.length, trimmed.length - SUFFIX.length);
  if (body.length === 0) throw new Error("embedded spec JSON is empty");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (err) {
    throw new Error(
      `embedded spec JSON is malformed: ${err instanceof Error ? err.message : "parse error"}`,
    );
  }
  return parseSpec(parsed);
}

// The model chooses bindings and blocks. Only the registry supplies the action.
export function reviewAction(spec: Spec) {
  if (!spec.blocks.includes("review")) return "";
  const source = JSON.stringify(spec.source),
    key = JSON.stringify(spec.key);
  return `function handle(input,state,data) {
 const rows=data[${source}], key=${key};
 const refuse=error=>({state,output:{ok:false,error}});
 if(!Array.isArray(rows)||typeof input.id!=="string"||!["approve","decline"].includes(input.decision))return refuse("Choose a record and a decision.");
 const matches=rows.filter(r=>Object.hasOwn(r,key)&&r[key]!=null&&String(r[key])===input.id);
 if(matches.length!==1)return refuse("Choose an assigned record with a unique key.");
 const decisions=state.decisions||[];
 if(decisions.some(row=>row.id===input.id))return refuse("This record has already been reviewed.");
 return {state:{decisions:[...decisions,{id:input.id,decision:input.decision}]},output:{ok:true}};
}`;
}
