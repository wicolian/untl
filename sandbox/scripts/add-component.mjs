#!/usr/bin/env node
// Vendors one shadcn registry item into the app template, checks it, and regenerates the catalog.
//
//   node sandbox/scripts/add-component.mjs @hairline/pace --name Pace --tags chart,data \
//     --use "A goal for a period and whether it will be met" --props "days, target, title?" \
//     --example '<Pace days={days} target={100} />'
//
// shadcn's own items (a plain name such as "slider", or @shadcn/slider) go to src/components/ui/;
// any other registry goes to src/kit/<registry>/. Items this one depends on by URL
// are vendored next to it. The script refuses an item that:
//   - needs an npm package the template does not have (adding a package is its own reviewed change),
//   - reaches the network or storage, runs code from text, or plays sound,
//   - has no licence from the allowed list, or a file over 40 KB.
// Afterwards it type-checks the template and adds the item to sandbox/kit/entries.json,
// sandbox/kit/THIRD_PARTY.md and sandbox/template/catalog.json. Read every file it wrote before
// committing: the checks catch the obvious, not everything.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { LICENSES, TAGS, TEMPLATE, ENTRIES, build, CATALOG } from "./catalog.mjs";

const MAX_FILE = 40 * 1024;
/** Things an app file must never do: the Untl frame has no network or storage, and nothing runs text as code. */
export const FORBIDDEN = [
  [/\bfetch\b/, "calls fetch"],
  [/\[\s*["'`](?:fetch|eval|open|Function)["'`]\s*\]|window\.open\b|\.src\s*=/, "reaches outside the page"],
  [/\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|sendBeacon/, "opens a network connection"],
  [/\beval\s*\(|\bnew\s+Function\s*\(/, "runs text as code"],
  [/\bimport\s*\(/, "loads code at run time"],
  [/localStorage|sessionStorage|indexedDB|document\.cookie/, "uses browser storage"],
  [/\bAudioContext\b|new\s+Audio\s*\(/, "plays sound"],
  [/(?:src|href)\s*=\s*["'`]https?:|url\(\s*["']?https?:/, "loads an outside file"],
];

/** Every reason a vendored file is refused; empty when it may go in. */
export function fileProblems(path, text) {
  const out = [];
  if (Buffer.byteLength(text) > MAX_FILE) out.push(`${path} is over 40 KB`);
  // The whole text is checked, comments included: stripping comments with a pattern can be
  // fooled by a string that looks like one. A comment that trips a check is read by a person.
  for (const [re, why] of FORBIDDEN) if (re.test(text)) out.push(`${path} ${why}`);
  return out;
}

const arg = (name) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? process.argv[at + 1] : undefined;
};

/** A registry css object ({"@keyframes x": {"from": {...}}}) as CSS text. */
function toCss(rule, body) {
  const inner = Object.entries(body)
    .map(([k, v]) => (typeof v === "object" ? toCss(k, v) : `  ${k}: ${v};`))
    .join("\n");
  return `${rule} {\n${inner}\n}`;
}

function view(item) {
  const out = execFileSync("npx", ["-y", "shadcn@latest", "view", item], { cwd: TEMPLATE, encoding: "utf8", maxBuffer: 20e6 });
  const data = JSON.parse(out);
  return Array.isArray(data) ? data[0] : data;
}

function main() {
  const item = process.argv[2];
  const name = arg("name");
  const use = arg("use");
  const props = arg("props");
  const example = arg("example");
  const tags = (arg("tags") ?? "").split(",").filter(Boolean);
  if (!item || item.startsWith("--") || !name || !use || !props || !example || !tags.length) {
    console.error("Usage: add-component.mjs <registry item> --name Name --use \"...\" --props \"...\" --example \"...\" --tags a,b [--license MIT]");
    process.exit(2);
  }
  if (tags.some((t) => !TAGS.includes(t))) throw Error(`tags must be some of ${TAGS.join(", ")}`);
  const shadcn = !item.startsWith("@") || item.startsWith("@shadcn/");
  const registry = shadcn ? "shadcn" : item.slice(1).split("/")[0];
  const folder = shadcn ? "src/components/ui" : `src/kit/${registry}`;
  const pkg = JSON.parse(readFileSync(join(TEMPLATE, "package.json"), "utf8"));
  const installed = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));

  const problems = [];
  const files = new Map();
  const css = [];
  let license = arg("license");
  const seen = new Set();
  const visit = (ref) => {
    if (seen.has(ref)) return;
    seen.add(ref);
    const it = view(ref);
    license ??= it.meta?.license;
    for (const dep of it.dependencies ?? []) {
      const bare = dep.replace(/(.)@.*$/, "$1");
      if (!installed.has(bare)) problems.push(`needs the npm package ${dep}, which the template does not have`);
    }
    for (const dep of it.registryDependencies ?? []) {
      if (/^https?:/.test(dep)) visit(dep);
      else if (!existsSync(join(TEMPLATE, "src/components/ui", dep.replace(/^@shadcn\//, "") + ".tsx")))
        problems.push(`needs the shadcn component ${dep}: add it first`);
    }
    if (Object.keys(it.cssVars ?? {}).length || it.tailwind) problems.push(`${ref} sets theme variables: map them onto the kit tokens by hand`);
    css.push(...Object.entries(it.css ?? {}).map(([rule, body]) => toCss(rule, body)));
    for (const f of it.files ?? []) {
      const target = `${folder}/${basename(f.target || f.path)}`;
      if (!/\.tsx?$/.test(target)) {
        problems.push(`${f.path} is not a .ts or .tsx file`);
        continue;
      }
      const text = f.content.replace(/from "@\/registry\/[^"]*\/ui\//g, 'from "@/components/ui/');
      problems.push(...fileProblems(target, text));
      for (const m of text.matchAll(/from\s+"([^"./@][^"]*)"/g)) {
        const bare = m[1].startsWith("@") ? m[1].split("/").slice(0, 2).join("/") : m[1].split("/")[0];
        if (!installed.has(bare)) problems.push(`${target} imports ${m[1]}, which the template does not have`);
      }
      files.set(target, text);
    }
  };
  visit(item);
  if (shadcn) license ??= "MIT";
  if (!license || !LICENSES.includes(license)) problems.push(`licence "${license ?? "none"}" is not one of ${LICENSES.join(", ")}: pass --license only after reading it`);
  if (problems.length) {
    console.error(`Refused ${item}:\n- ` + [...new Set(problems)].join("\n- "));
    process.exit(1);
  }

  for (const [path, text] of files) {
    mkdirSync(dirname(join(TEMPLATE, path)), { recursive: true });
    writeFileSync(join(TEMPLATE, path), text);
    console.log("wrote", path);
  }
  // Keyframes and rules the item ships go into the locked kit stylesheet, once.
  const sheet = join(TEMPLATE, "src/kit/kit.css");
  const now = readFileSync(sheet, "utf8");
  const add = css.filter((block) => !now.includes(block.split("{")[0].trim()));
  if (add.length) writeFileSync(sheet, `${now.trimEnd()}\n\n/* ${item} */\n${add.join("\n")}\n`);
  execFileSync("npx", ["tsc", "--noEmit", "-p", "."], { cwd: TEMPLATE, stdio: "inherit" });

  const entries = JSON.parse(readFileSync(ENTRIES, "utf8"));
  const main = [...files.keys()].find((p) => p.endsWith(basename(item) + ".tsx")) ?? [...files.keys()][0];
  entries[name] = { file: main, use, props, example: example.split("\n"), tags, source: shadcn ? "shadcn" : item, ...(shadcn ? {} : { license }) };
  // Files that came in as dependencies get a short entry of their own so the catalog stays complete.
  for (const p of files.keys())
    if (p !== main && !Object.values(entries).some((e) => e.file === p))
      entries[basename(p, ".tsx")] = { file: p, use: `Used by ${name}.`, props: "See the file.", example: [`// used by ${name}`], tags, source: `@${registry}/${basename(p, ".tsx")}`, license };
  writeFileSync(ENTRIES, JSON.stringify(entries, null, 2) + "\n");
  if (!shadcn) appendFileSync(join(TEMPLATE, "..", "kit", "THIRD_PARTY.md"), `\n- ${item}: ${[...files.keys()].join(", ")}. ${license}.\n`);

  const { problems: left, text } = build();
  if (left.length) {
    console.error(left.join("\n"));
    process.exit(1);
  }
  writeFileSync(CATALOG, text);
  console.log(`Added ${name}. Read the files above, then run the sandbox tests and check the packed size.`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
