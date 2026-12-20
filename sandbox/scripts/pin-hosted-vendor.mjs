// Rebuilds the pinned three.js vendor file the hosted guest runtime ships at
// /vendor/ and rewrites runtime/vendor/ and sandbox/hosted-vendor.json.
// Run from the repo root after `npm ci` in sandbox/template:
//   node sandbox/scripts/pin-hosted-vendor.mjs
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const templateDir = join(root, "sandbox", "template");
const specs = [
  "three",
  "three/examples/jsm/controls/OrbitControls.js",
  "three/examples/jsm/controls/PointerLockControls.js",
  "three/addons/controls/OrbitControls.js",
  "three/addons/controls/PointerLockControls.js",
];
const version = JSON.parse(await readFile(join(templateDir, "node_modules", "three", "package.json"), "utf8")).version;
const work = await mkdtemp(join(tmpdir(), "untl-pin-three-"));
const run = (cmd, args, opts) =>
  new Promise((done) => {
    const child = spawn(cmd, args, opts);
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (code) => done({ code, output }));
  });
try {
  await writeFile(join(work, "package.json"), JSON.stringify({ name: "untl-pin-three", private: true, type: "module" }));
  await symlink(join(templateDir, "node_modules"), join(work, "node_modules"), "dir");
  const lines = specs.map((s, i) => `import * as m${i} from ${JSON.stringify(s)};`);
  lines.push("window.__untlVendor = window.__untlVendor || {};");
  specs.forEach((s, i) => lines.push(`window.__untlVendor[${JSON.stringify(s)}] = m${i};`));
  await writeFile(join(work, "entry.mjs"), lines.join("\n") + "\n");
  const outDir = join(work, "out");
  const runner = join(work, "runner.mjs");
  await writeFile(
    runner,
    `import { build } from "vite";
const [entry, outDir, root] = process.argv.slice(2);
await build({ configFile: false, root, logLevel: "warn", build: {
  outDir, emptyOutDir: true, write: true, minify: true, cssCodeSplit: false,
  lib: { entry, formats: ["iife"], name: "__untlPkg", fileName: () => "vendor.js" },
  rollupOptions: { output: { inlineDynamicImports: true } },
} });
`,
  );
  const built = await run(process.execPath, [runner, join(work, "entry.mjs"), outDir, work], {
    cwd: work,
    env: { ...process.env, NODE_ENV: "production", HOME: work, TMPDIR: work, CI: "1" },
  });
  if (built.code !== 0) throw new Error(built.output);
  const code = await readFile(join(outDir, "vendor.js"), "utf8");
  const sha256 = createHash("sha256").update(code).digest("hex");
  const integrity = "sha384-" + createHash("sha384").update(code).digest("base64");
  const file = `three@${version}-${sha256}.js`;
  const vendorDir = join(root, "runtime", "vendor");
  await mkdir(vendorDir, { recursive: true });
  for (const name of await (await import("node:fs/promises")).readdir(vendorDir)) {
    if (name.startsWith("three@") && name !== file) await rm(join(vendorDir, name));
  }
  await cp(join(outDir, "vendor.js"), join(vendorDir, file));
  await cp(join(templateDir, "node_modules", "three", "LICENSE"), join(vendorDir, "THREE-LICENSE.txt"));
  const manifest = {
    three: {
      name: "three",
      version,
      file,
      sha256,
      integrity,
      url: `/vendor/${file}`,
      specs,
    },
  };
  await writeFile(join(root, "sandbox", "hosted-vendor.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`${file} (${Buffer.byteLength(code, "utf8")} bytes)`);
} finally {
  await rm(work, { recursive: true, force: true });
}
