// The build sandbox: one function, runSandbox(request), used by the Lambda handler, the CLI
// and the tests. Contract: docs/sandbox.md.
//
// Per call it copies the template (without node_modules) to a fresh folder under the temp
// directory, links the template's read-only node_modules, writes the given files under src/,
// runs one fixed command with no shell, and removes the folder. Nothing is installed and
// nothing needs the network.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { appModule, pack } from "./pack.mjs";

// Bound startup, JS execution and cleanup independently of the app clock.
function checkMount(js, vendors, title, remaining) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./mount.mjs", import.meta.url), {
      workerData: { js, vendors, title }, execArgv: [], env: {},
    });
    const timer = setTimeout(() => {
      resolve({ problem: "The preview did not start in time." });
      void worker.terminate();
    }, Math.min(2600, remaining));
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("The preview check stopped unexpectedly."));
    });
  });
}

const here = dirname(fileURLToPath(import.meta.url));

export const LIMITS = Object.freeze({
  files: 200,
  totalBytes: 2 * 1024 * 1024,
  pathLength: 200,
  logBytes: 20 * 1024,
  diagnostics: 100,
});
export const COMMANDS = Object.freeze(["build", "typecheck"]);
export const EXTENSIONS = Object.freeze([".ts", ".tsx", ".css", ".json", ".svg"]);
export const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
export const PACKAGE_KEY = /^[0-9a-f]{128}$/;
export const MAX_PACKAGES = 200;
// Heavy kit libraries that are served as vendor files when an app imports them.
export const HEAVY_KIT = Object.freeze(["three"]);
// The pinned three.js build the hosted guest runtime ships in its own package
// (runtime/vendor/<file>), so a hosted page loads it from its own origin's
// /vendor/ path instead of inlining it. Built from the template's three@0.187.0
// by sandbox/scripts/pin-hosted-vendor.mjs; hash and SRI stay pinned here.
export const HOSTED_VENDOR = Object.freeze(JSON.parse(readFileSync(new URL("./hosted-vendor.json", import.meta.url), "utf8")));

const rootPackage = (spec) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);

/** The external packages (and specifiers) an app actually imports, walking from its entry. */
async function usedExternals(work, externals) {
  const found = new Map();
  const seen = new Set();
  const queue = ["src/App.tsx", "src/main.tsx"];
  const resolveLocal = (from, spec) => {
    const base = spec.startsWith("@/") ? join("src", spec.slice(2)) : join(dirname(from), spec);
    const target = base.replaceAll("\\", "/");
    for (const candidate of [target, `${target}.ts`, `${target}.tsx`, `${target}.js`, `${target}.jsx`, `${target}/index.ts`, `${target}/index.tsx`]) {
      if (existsSync(join(work, candidate))) return candidate;
    }
    return null;
  };
  while (queue.length) {
    const rel = queue.pop();
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    let text;
    try {
      text = await readFile(join(work, rel), "utf8");
    } catch {
      continue;
    }
    if (!/\.(?:[cm]?[jt]sx?)$/.test(rel)) continue;
    const re = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
    let m;
    while ((m = re.exec(text))) {
      const spec = m[1];
      if (spec.startsWith(".") || spec.startsWith("@/")) {
        const local = resolveLocal(rel, spec);
        if (local) queue.push(local);
      } else if (!/^[a-z]+:/i.test(spec)) {
        const root = rootPackage(spec);
        if (externals.has(root)) {
          if (!found.has(root)) found.set(root, new Set());
          found.get(root).add(spec);
        }
      }
    }
  }
  return found;
}

/** Build one vendor IIFE file from the cached packages and return its code. */
async function buildVendor(work, pkg, specs, env, timeoutMs) {
  const safe = pkg.replaceAll("/", "__").replace(/[^a-zA-Z0-9._@-]/g, "_");
  const entry = join(work, `.untl-vendor-${safe}.mjs`);
  const lines = specs.map((s, i) => `import * as m${i} from ${JSON.stringify(s)};`);
  lines.push("window.__untlVendor = window.__untlVendor || {};");
  specs.forEach((s, i) => lines.push(`window.__untlVendor[${JSON.stringify(s)}] = m${i};`));
  await writeFile(entry, lines.join("\n") + "\n", "utf8");
  const outDir = join(work, `.untl-vendor-out-${safe}`);
  const runner = join(work, ".untl-vendor-build.mjs");
  await writeFile(
    runner,
    `import { build } from "vite";
const [entry, outDir, root] = process.argv.slice(2);
await build({ configFile: false, root, logLevel: "silent", build: {
  outDir, emptyOutDir: true, write: true, minify: true, cssCodeSplit: false,
  lib: { entry, formats: ["iife"], name: "__untlPkg", fileName: () => "vendor.js" },
  rollupOptions: { output: { inlineDynamicImports: true } },
} });
`,
    "utf8",
  );
  const built = await start(process.execPath, [runner, entry, outDir, work], { cwd: work, env, timeoutMs }).done;
  if (built.code !== 0) throw new Error(`The vendor build for ${pkg} failed. ${built.output.slice(-4000)}`);
  let code = await readFile(join(outDir, "vendor.js"), "utf8");
  const cssPath = join(outDir, "style.css");
  if (existsSync(cssPath)) {
    const css = await readFile(cssPath, "utf8");
    code = `(function(){var s=document.createElement("style");s.textContent=${JSON.stringify(css)};document.head.appendChild(s)})();\n${code}`;
  }
  return { safe, code };
}

/** Why one approved package entry is refused, or null. */
export function packageProblem(pkg) {
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return "Each package must be an object with name, version and key.";
  const extra = Object.keys(pkg).filter((k) => !["name", "version", "key"].includes(k));
  if (extra.length) return `A package takes name, version and key only (got ${extra.join(", ")}).`;
  if (typeof pkg.name !== "string" || pkg.name.length > 214 || !PACKAGE_NAME.test(pkg.name) || pkg.name.includes(".."))
    return `Invalid package name ${JSON.stringify(pkg.name)}.`;
  if (typeof pkg.version !== "string" || !pkg.version || pkg.version.length > 64 || /[\u0000-\u001f\u007f/\\]/.test(pkg.version))
    return `Invalid version for ${pkg.name}.`;
  if (typeof pkg.key !== "string" || !PACKAGE_KEY.test(pkg.key))
    return `Invalid cache key for ${pkg.name}.`;
  return null;
}
// The page and the bridge wrapper are part of the contract with Untl, so the agent cannot
// change them. Everything outside src/ is refused by the path rule.
export const LOCKED = Object.freeze([/^src\/components\/ui\//, /^src\/kit\//, /^src\/lib\/untl\.ts$/]);
const TEMPLATE_ENTRIES = ["index.html", "package.json", "tsconfig.json", "vite.config.ts", "components.json", "src"];

/** Why a path is refused, or null when it may be written. */
export function pathProblem(path) {
  if (typeof path !== "string" || !path) return "The path is empty.";
  if (path.length > LIMITS.pathLength) return `The path is longer than ${LIMITS.pathLength} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return "The path has a backslash or a control character.";
  if (!path.startsWith("src/")) return "Only files under src/ can be written.";
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".."))
    return "The path has an empty, '.' or '..' part.";
  if (LOCKED.some((re) => re.test(path)))
    return "This file is locked: src/components/ui/**, src/kit/** and src/lib/untl.ts cannot change. Add a new file under src/components/ instead.";
  const ext = EXTENSIONS.find((e) => path.endsWith(e));
  if (!ext || path.length === ext.length) return `Use one of these file types: ${EXTENSIONS.join(" ")}.`;
  return null;
}

// CSS can name other files and even load JavaScript at build time (@plugin, @config). The
// agent's CSS may only import its own files under src/ and installed packages.
const CSS_LOADS_CODE = /@(?:plugin|config)\b/i;
const CSS_PATH = /@(import|reference|source)\s+(?:url\(\s*)?(?:(["'])([^"']*)\2|([^\s"');]+))/gi;

/** Line and reason for the first refused CSS directive, or null. */
export function cssProblem(path, text) {
  const lineOf = (index) => text.slice(0, index).split("\n").length;
  const code = CSS_LOADS_CODE.exec(text);
  if (code) return { line: lineOf(code.index), message: "@plugin and @config are not allowed: they would run code during the build." };
  for (const m of text.matchAll(CSS_PATH)) {
    const target = m[3] ?? m[4];
    let ok;
    if (target.includes("\\")) ok = false;
    else if (/^(?:not|inline)\b/.test(target) && m[4] !== undefined) ok = true;
    else if (target.startsWith(".")) {
      const parts = path.split("/").slice(0, -1);
      for (const part of target.split("/")) {
        if (part === "..") parts.pop();
        else if (part !== "." && part !== "") parts.push(part);
      }
      ok = parts[0] === "src" && parts.length > 1;
    } else {
      ok = /^[@a-z0-9][\w@./-]*$/i.test(target) && !target.split("/").includes("..") && !/^[a-z]+:/i.test(target);
    }
    if (!ok) return { line: lineOf(m.index), message: `@${m[1]} may name only files under src/ or an installed package, not "${target}".` };
  }
  return null;
}

/** Checks a request. Returns { command, files, problems } with problems as diagnostics. */
export function checkRequest(request) {
  const problems = [];
  const fail = (file, message) => problems.push({ file, line: 0, col: 0, message });
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    fail("", "Send a JSON object with files and command.");
    return { command: "", files: {}, problems };
  }
  const command = typeof request.command === "string" ? request.command : "";
  if (!COMMANDS.includes(command)) fail("", `command must be one of: ${COMMANDS.join(", ")}.`);
  const extra = Object.keys(request).filter((k) => k !== "files" && k !== "command" && k !== "packages" && k !== "pinnedVendor");
  if (extra.length) fail("", `Unknown field: ${extra.join(", ")}. Send only files, command, packages and pinnedVendor.`);
  const pinnedVendor = request.pinnedVendor === true;
  if (request.pinnedVendor !== undefined && typeof request.pinnedVendor !== "boolean") fail("", "pinnedVendor must be true or false.");
  const packages = request.packages ?? [];
  if (!Array.isArray(packages)) fail("", "packages must be a list of approved packages.");
  else {
    if (packages.length > MAX_PACKAGES) fail("", `Send at most ${MAX_PACKAGES} packages; this request has ${packages.length}.`);
    const seen = new Set();
    for (const pkg of packages) {
      const why = packageProblem(pkg);
      if (why) { fail("package.json", why); continue; }
      if (seen.has(pkg.name)) fail("package.json", `Package ${pkg.name} is listed twice.`);
      seen.add(pkg.name);
    }
  }
  const files = request.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) {
    fail("", "files must be an object of path to text.");
    return { command, files: {}, problems };
  }
  const paths = Object.keys(files);
  if (paths.length > LIMITS.files) fail("", `Send at most ${LIMITS.files} files; this request has ${paths.length}.`);
  let total = 0;
  const seen = new Set();
  for (const path of paths) {
    const why = pathProblem(path);
    if (why) {
      fail(path, why);
      continue;
    }
    const lower = path.toLowerCase();
    if (seen.has(lower)) fail(path, "Two files differ only in letter case.");
    seen.add(lower);
    if (typeof files[path] !== "string") {
      fail(path, "File content must be text.");
      continue;
    }
    total += Buffer.byteLength(files[path], "utf8");
    if (path.endsWith(".css")) {
      const css = cssProblem(path, files[path]);
      if (css) problems.push({ file: path, line: css.line, col: 1, message: css.message });
    }
  }
  if (total > LIMITS.totalBytes) fail("", `Send at most 2 MB of files in all; this request has ${total} bytes.`);
  return { command, files, packages: Array.isArray(packages) ? packages : [], pinnedVendor, problems };
}

/** Keeps the last `max` bytes of UTF-8 text without splitting a character. */
export function tail(text, max = LIMITS.logBytes) {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return text;
  let start = buf.length - max;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

const TSC_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
const TSC_FILE_ERROR = /^(.+?): error (TS\d+): (.*)$/;
const TSC_GLOBAL = /^error (TS\d+): (.*)$/;

/** Diagnostics from `tsc --pretty false` output. Continuation lines join their message. */
export function parseTsc(output) {
  const out = [];
  for (const line of output.split(/\r?\n/)) {
    let m;
    if ((m = TSC_LINE.exec(line))) out.push({ file: m[1], line: +m[2], col: +m[3], message: `${m[4]}: ${m[5]}` });
    else if ((m = TSC_FILE_ERROR.exec(line))) out.push({ file: m[1], line: 0, col: 0, message: `${m[2]}: ${m[3]}` });
    else if ((m = TSC_GLOBAL.exec(line))) out.push({ file: "", line: 0, col: 0, message: `${m[1]}: ${m[2]}` });
    else if (out.length && /^\s+\S/.test(line)) out[out.length - 1].message += "\n" + line.trim();
  }
  return out;
}

// Vite and Rolldown print the failing file as "file: /work/src/x.tsx:3:7", as
// "[plugin ...] /work/src/x.css:1:1: message" or inside a code frame. All paths are made
// relative to the project before this runs.
const VITE_FILE = /(?:^|\s|\()((?:src|index\.html)[^\s:()"']*?\.(?:tsx?|css|json|svg|html))(?::(\d+)(?::(\d+))?)?/;

/** Diagnostics from a failed `vite build`. */
export function parseVite(output) {
  const lines = output.split(/\r?\n/).map((l) => l.replace(/\u001b\[[0-9;]*m/g, ""));
  const start = lines.findIndex((l) => /error during build|^\[vite\]|Error:|\berror\b/i.test(l));
  const body = start < 0 ? lines : lines.slice(start);
  const message =
    body
      .map((l) => l.trim())
      .filter(
        (l) =>
          l &&
          !/^error during build:?$/i.test(l) &&
          !/^Build failed with \d+ errors?:?$/i.test(l) &&
          !/^at\s/.test(l) &&
          !/^errors?: \[/.test(l) &&
          !/^[{}()\]]+$/.test(l) &&
          !/^[\d\s]*[|│╭╰─┬┴^~]/.test(l),
      )
      .map((l) => l.replace(/^Error:\s*/, ""))
      .slice(0, 6)
      .join("\n") || "vite build failed.";
  let where = null;
  for (const line of body) {
    const m = VITE_FILE.exec(line);
    if (m) {
      where = { file: m[1], line: +(m[2] || 0), col: +(m[3] || 0) };
      if (m[2]) break;
    }
  }
  return [{ file: where?.file || "", line: where?.line || 0, col: where?.col || 0, message }];
}

function nativeTsc(templateDir) {
  const arch = { arm64: "arm64", x64: "x64" }[process.arch];
  const native = join(templateDir, "node_modules", "@typescript", `typescript-${process.platform}-${arch}`, "lib", "tsc");
  if (existsSync(native)) return { file: native, args: [] };
  return { file: process.execPath, args: [join(templateDir, "node_modules", "typescript", "bin", "tsc")] };
}

function start(file, args, { cwd, env, timeoutMs }) {
  let child;
  const done = new Promise((finish) => {
    let output = "";
    let timedOut = false;
    child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk) => {
      output += chunk.toString("utf8");
      if (output.length > 400_000) output = output.slice(-200_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, Math.max(1, timeoutMs));
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({ code: -1, output: output + String(error), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ code: code ?? -1, output, timedOut });
    });
  });
  return { done, kill: () => child.kill("SIGKILL") };
}

function relativeTo(work, text, templateDir) {
  // Paths can come out as the folder we made or its real path (the temp folder can be a link).
  let out = text;
  for (const prefix of new Set([work, safeReal(work)])) out = out.split(prefix + sep).join("").split(prefix).join(".");
  if (templateDir) for (const prefix of new Set([templateDir, safeReal(templateDir)])) out = out.split("file://" + prefix).join("").split(prefix).join("");
  return out;
}
function safeReal(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function titleOf(files) {
  const raw = files["src/app.json"];
  if (typeof raw !== "string") return undefined;
  try {
    const title = JSON.parse(raw)?.title;
    return typeof title === "string" && title.trim() ? title.trim().slice(0, 120) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs one sandbox request. Never throws: every outcome is a response object.
 * @param {unknown} request `{ files, command }`, see docs/sandbox.md
 * @param {{ templateDir?: string, workRoot?: string, timeoutMs?: number, vendor?: boolean, kit?: string }} [options]
 *   `vendor: false` keeps heavy kit libraries and packages inline in the page: the caller
 *   cannot serve `/vendor/` files where the page is published (the hosted guest runtime).
 *   With `vendor: false`, a build whose kit list (`options.kit` or UNTL_SANDBOX_KIT, or
 *   `request.pinnedVendor` from the server that read it) contains `three` loads the
 *   pinned three.js build from the hosted runtime's `/vendor/` path instead of inlining it.
 *   Default: on, unless UNTL_SANDBOX_VENDOR=0.
 */
export async function runSandbox(request, options = {}) {
  const started = performance.now();
  const templateDir = resolve(options.templateDir || process.env.UNTL_SANDBOX_TEMPLATE || join(here, "template"));
  const workRoot = options.workRoot || process.env.UNTL_SANDBOX_WORK || tmpdir();
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  const { command, files, packages, pinnedVendor, problems } = checkRequest(request);
  const reply = (fields) => ({
    ok: false,
    command,
    exitCode: 1,
    durationMs: Math.round(performance.now() - started),
    diagnostics: [],
    log: "",
    ...fields,
  });

  if (problems.length) {
    const error = problems.length === 1 ? problems[0].message : `${problems.length} problems with the request; see diagnostics.`;
    return reply({ exitCode: 2, diagnostics: problems.slice(0, LIMITS.diagnostics), log: problems.map((p) => (p.file ? p.file + ": " : "") + p.message).join("\n"), error });
  }

  const cacheDir = resolve(options.packageCache || process.env.UNTL_PACKAGE_CACHE || join(here, "..", ".untl", "packages"));
  const packageDirs = [];
  for (const pkg of packages) {
    const dir = join(cacheDir, "packages", pkg.key);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    } catch {
      manifest = null;
    }
    if (!manifest || manifest.name !== pkg.name || manifest.version !== pkg.version) {
      return reply({
        exitCode: 2,
        diagnostics: [{ file: "package.json", line: 0, col: 0, message: `The package ${pkg.name}@${pkg.version} is not in the package cache.` }],
        log: `The package ${pkg.name}@${pkg.version} is not in the package cache.\n`,
        error: `The package ${pkg.name}@${pkg.version} is not in the package cache.`,
      });
    }
    packageDirs.push([pkg.name, dir]);
  }

  let work;
  let log = "";
  try {
    work = await mkdtemp(join(workRoot, "untl-sandbox-"));
    await Promise.all(
      TEMPLATE_ENTRIES.map((name) => cp(join(templateDir, name), join(work, name), { recursive: true, errorOnExist: false })),
    );
    if (packageDirs.length === 0) {
      await symlink(join(templateDir, "node_modules"), join(work, "node_modules"), "dir");
    } else {
      // The template's own packages plus approved packages from the cache only.
      // Nothing is installed and nothing touches the network.
      const modules = join(work, "node_modules");
      const templateModules = join(templateDir, "node_modules");
      await mkdir(modules, { recursive: true });
      for (const entry of await readdir(templateModules, { withFileTypes: true })) {
        if (entry.name.startsWith("@") && entry.isDirectory()) {
          await mkdir(join(modules, entry.name), { recursive: true });
          for (const child of await readdir(join(templateModules, entry.name), { withFileTypes: true })) {
            await symlink(join(templateModules, entry.name, child.name), join(modules, entry.name, child.name), child.isDirectory() ? "dir" : "file");
          }
        } else {
          await symlink(join(templateModules, entry.name), join(modules, entry.name), entry.isDirectory() ? "dir" : "file");
        }
      }
      for (const [name, dir] of packageDirs) {
        const target = join(modules, name);
        if (name.startsWith("@")) await mkdir(dirname(target), { recursive: true });
        await symlink(dir, target, "dir");
      }
    }
    for (const [path, text] of Object.entries(files)) {
      const target = join(work, path);
      if (!target.startsWith(join(work, "src") + sep)) throw new Error("Path left the project.");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text, "utf8");
    }

    const env = {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: work,
      TMPDIR: work,
      NODE_ENV: "production",
      UNTL_SANDBOX_CACHE: join(work, ".vite-cache"),
      UNTL_SANDBOX_OUT: join(work, "dist"),
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: "1",
      UNTL_SANDBOX_ALLOWED: JSON.stringify([join(templateDir, "node_modules"), join(cacheDir, "packages")]),
    };
    const remaining = () => deadline - Date.now();

    // Approved packages and heavy kit libraries are built once into separate
    // content-addressed vendor files. The app page keeps only its own code.
    const templatePkg = JSON.parse(await readFile(join(templateDir, "package.json"), "utf8"));
    const externals = new Set(packages.map((p) => p.name));
    for (const heavy of HEAVY_KIT) if (templatePkg.dependencies?.[heavy]) externals.add(heavy);
    const vendorFiles = [];
    const vendorScripts = [];
    const splitVendor = options.vendor ?? process.env.UNTL_SANDBOX_VENDOR !== "0";
    const kit = (options.kit ?? process.env.UNTL_SANDBOX_KIT ?? "").split(",").map((item) => item.trim());
    // Hosted pages cannot store vendor files, but the hosted guest runtime ships the pinned
    // three.js build at a fixed content-addressed path under /vendor/. Use it only when the
    // server's kit list says three is available and the app imports only pinned specifiers;
    // anything else stays inline, as before.
    const pinnedThree = !splitVendor && (pinnedVendor || kit.includes("three")) ? HOSTED_VENDOR.three : null;
    let usedPinned = false;
    if (command === "build" && !splitVendor && pinnedThree && templatePkg.dependencies?.three) {
      const used = await usedExternals(work, new Set(["three"]));
      const specs = [...(used.get("three") || [])].sort();
      if (specs.length && specs.every((spec) => pinnedThree.specs.includes(spec))) {
        env.UNTL_SANDBOX_EXTERNALS = JSON.stringify(["three"]);
        vendorScripts.push({ url: pinnedThree.url, integrity: pinnedThree.integrity });
        usedPinned = true;
      }
    }
    if (command === "build" && externals.size && splitVendor) {
      const used = await usedExternals(work, externals);
      const names = [...used.keys()].sort();
      if (names.length) {
        env.UNTL_SANDBOX_EXTERNALS = JSON.stringify(names);
        for (const pkg of names) {
          const specs = [...used.get(pkg)].sort();
          const pinned = packages.find((p) => p.name === pkg);
          const version = pinned?.version || templatePkg.dependencies?.[pkg] || "0.0.0";
          const { safe, code } = await buildVendor(work, pkg, specs, env, remaining());
          const sha256 = createHash("sha256").update(code).digest("hex");
          const integrity = `sha384-${createHash("sha384").update(code).digest("base64")}`;
          const file = `${safe}@${version}-${sha256}.js`;
          const url = `/vendor/${file}`;
          vendorScripts.push({ url, integrity });
          vendorFiles.push({ name: pkg, version, file, sha256, integrity, url, code });
        }
      }
    }

    // A build runs the type check and the bundler side by side and keeps the bundle only when
    // the type check passes, so its answer is the same as running them one after the other.
    const tsc = nativeTsc(templateDir);
    const checking = start(tsc.file, [...tsc.args, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"], { cwd: work, env, timeoutMs: remaining() });
    const bundling =
      command === "build"
        ? start(process.execPath, [join(templateDir, "node_modules", "vite", "bin", "vite.js"), "build", "--configLoader", "runner"], { cwd: work, env, timeoutMs: remaining() })
        : null;
    const checked = await checking.done;
    const tscOut = relativeTo(work, checked.output, templateDir);
    log += "$ tsc --noEmit\n" + (tscOut || "No type errors.\n");
    if (checked.timedOut || checked.code !== 0) {
      bundling?.kill();
      await bundling?.done;
    }
    if (checked.timedOut) return reply({ exitCode: 3, log: tail(log), error: "The type check ran out of time." });
    if (checked.code !== 0) {
      const diagnostics = parseTsc(tscOut);
      return reply({
        diagnostics: (diagnostics.length ? diagnostics : [{ file: "", line: 0, col: 0, message: tail(tscOut, 2000) || "tsc failed." }]).slice(0, LIMITS.diagnostics),
        log: tail(log),
      });
    }
    if (!bundling) return reply({ ok: true, exitCode: 0, log: tail(log) });

    const built = await bundling.done;
    const viteOut = relativeTo(work, built.output, templateDir);
    log += "\n$ vite build\n" + (viteOut || "Built.\n");
    if (built.timedOut) return reply({ exitCode: 3, log: tail(log), error: "The build ran out of time." });
    if (built.code !== 0) return reply({ diagnostics: parseVite(viteOut), log: tail(log) });

    let raw;
    if (vendorScripts.length) {
      // The app build wrote separate assets; keep only the app entry and styles in the page.
      const manifest = JSON.parse(await readFile(join(work, "dist", ".vite", "manifest.json"), "utf8"));
      const entry = manifest["index.html"] || Object.values(manifest).find((e) => e.isEntry);
      if (!entry) throw new Error("The build produced no entry file.");
      const js = await readFile(join(work, "dist", entry.file), "utf8");
      const css = (await Promise.all((entry.css || []).map((f) => readFile(join(work, "dist", f), "utf8")))).join("\n");
      raw = `<!doctype html>\n<html lang="en">\n<head>\n<title></title>\n<style>${css}</style>\n</head>\n<body>\n<div id="root"></div>\n<script type="module">${js}</script>\n</body>\n</html>\n`;
    } else {
      raw = await readFile(join(work, "dist", "index.html"), "utf8");
    }
    const began = performance.now();
    const previewVendors = vendorFiles.map(v => v.code);
    if (usedPinned) {
      const baked = join(here, "vendor", pinnedThree.file);
      const path = existsSync(baked) ? baked : join(here, "..", "runtime", "vendor", pinnedThree.file);
      previewVendors.push(await readFile(path, "utf8"));
    }
    const title = titleOf(files);
    const { problem, unavailable } = await checkMount(appModule(raw), previewVendors, title, remaining());
    log += `\nPreview (${Math.round(performance.now() - began)} ms): ${problem || unavailable || "mounted"}\n`;
    if (problem) {
      return reply({
        diagnostics: [{ file: "src/App.tsx", line: 0, col: 0, message: "Preview failed: " + problem }],
        log: tail(log),
      });
    }
    const html = pack(raw, { title, vendor: vendorScripts });
    const bytes = Buffer.byteLength(html, "utf8");
    log += `\nPacked ${Buffer.byteLength(raw, "utf8")} bytes into ${bytes} bytes.\n`;
    if (vendorFiles.length) log += `Vendor files: ${vendorFiles.map((v) => `${v.name}@${v.version} (${Buffer.byteLength(v.code, "utf8")} bytes)`).join(", ")}.\n`;
    if (usedPinned) log += `Vendor files: three@${pinnedThree.version} (pinned at ${pinnedThree.url}).\n`;
    return reply({ ok: true, exitCode: 0, log: tail(log), html, bytes, ...(vendorFiles.length ? { vendor: vendorFiles } : {}) });
  } catch (error) {
    log += `\n${error?.stack || error}\n`;
    return reply({ exitCode: 3, log: tail(work ? relativeTo(work, log, templateDir) : log), error: "The sandbox failed before it could finish. Try again." });
  } finally {
    if (work) await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
