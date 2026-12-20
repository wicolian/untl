// Contract tests for the build sandbox (docs/sandbox.md). They run the local runner, which
// is the same runSandbox the Lambda calls. Set UNTL_SANDBOX_FUNCTION to run the same cases
// against a deployed Lambda through client.mjs instead.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { sandbox } from "../client.mjs";
import { pack } from "../pack.mjs";
import { runSandbox } from "../run.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const UNTL_APP_LIMIT = 345_000; // src/appfile.rs MAX_FILE_BYTES

function fixture(name) {
  const root = join(here, "fixtures", name);
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(root, path).split("\\").join("/")] = readFileSync(path, "utf8");
    }
  };
  walk(join(root, "src"));
  return files;
}

function shape(r) {
  assert.equal(typeof r.ok, "boolean");
  assert.equal(typeof r.command, "string");
  assert.equal(typeof r.exitCode, "number");
  assert.equal(typeof r.durationMs, "number");
  assert.ok(Array.isArray(r.diagnostics));
  for (const d of r.diagnostics) {
    assert.deepEqual(Object.keys(d).sort(), ["col", "file", "line", "message"]);
    assert.equal(typeof d.file, "string");
    assert.equal(typeof d.line, "number");
    assert.equal(typeof d.col, "number");
    assert.equal(typeof d.message, "string");
  }
  assert.equal(typeof r.log, "string");
  assert.ok(Buffer.byteLength(r.log) <= 20 * 1024);
  if (r.html !== undefined) assert.equal(r.bytes, Buffer.byteLength(r.html, "utf8"));
}

test("refuses locked files, paths outside src and bad names, and runs nothing", async () => {
  const files = {
    "src/components/ui/button.tsx": "export const x = 1;",
    "src/lib/untl.ts": "export {}",
    "package.json": "{}",
    "vite.config.ts": "export default {}",
    "tsconfig.json": "{}",
    "index.html": "<p>hi</p>",
    "src/../package.json": "{}",
    "/etc/passwd.ts": "",
    "src\\App.tsx": "",
    "src/run.sh": "echo",
    "src/components/Fine.tsx": "export const fine = 1;",
  };
  const r = await sandbox({ files, command: "build" });
  shape(r);
  assert.equal(r.ok, false);
  assert.equal(r.exitCode, 2);
  assert.equal(r.html, undefined);
  assert.ok(r.error);
  const refused = r.diagnostics.map((d) => d.file).sort();
  assert.deepEqual(refused, Object.keys(files).filter((f) => f !== "src/components/Fine.tsx").sort());
  assert.match(r.diagnostics.find((d) => d.file === "src/components/ui/button.tsx").message, /locked/);
});

test("refuses a bad command, extra fields, too many files and too many bytes", async () => {
  for (const request of [
    { files: {}, command: "npm install" },
    { files: {}, command: "build", shell: "ls" },
    { files: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`src/f${i}.ts`, ""])), command: "typecheck" },
    { files: { "src/big.ts": "x".repeat(2 * 1024 * 1024 + 1) }, command: "typecheck" },
    null,
  ]) {
    const r = await sandbox(request);
    shape(r);
    assert.equal(r.exitCode, 2, JSON.stringify(r.diagnostics));
    assert.equal(r.ok, false);
  }
});

test("a build cannot read files outside the project or run code from CSS", async () => {
  const app = 'import "./x.css";\nexport default function App() {\n  return <p className="a">x</p>;\n}\n';
  const env = await sandbox({
    files: { "src/App.tsx": 'import env from "/proc/self/environ?raw";\nexport default function App() {\n  return <p>{env}</p>;\n}\n' },
    command: "build",
  });
  assert.equal(env.exitCode, 1);
  assert.equal(env.html, undefined);
  assert.match(env.diagnostics[0].message, /Only files under src\/ and the installed packages/);
  for (const css of ['@import "/etc/hostname";', '@import url(/etc/hostname);', '@plugin "./evil.ts";', '@config "../tailwind.js";']) {
    const r = await sandbox({ files: { "src/x.css": css + "\n", "src/App.tsx": app }, command: "build" });
    shape(r);
    assert.equal(r.exitCode, 2, css);
    assert.deepEqual([r.diagnostics[0].file, r.diagnostics[0].line], ["src/x.css", 1]);
  }
});

test("a type error comes back with its file, line and column", async () => {
  const files = fixture("six-file");
  files["src/components/Summary.tsx"] = files["src/components/Summary.tsx"].replace(
    "const done = byStatus.done ?? 0;",
    'const done: number = "none";',
  );
  for (const command of ["typecheck", "build"]) {
    const r = await sandbox({ files, command });
    shape(r);
    assert.equal(r.ok, false);
    assert.equal(r.exitCode, 1);
    assert.equal(r.html, undefined);
    const d = r.diagnostics.find((x) => x.file === "src/components/Summary.tsx");
    assert.ok(d, JSON.stringify(r.diagnostics));
    assert.equal(d.line, 7);
    assert.ok(d.col > 0);
    assert.match(d.message, /^TS2322: /);
  }
});

test("a build error that only vite sees names the file", async () => {
  const files = { "src/App.tsx": 'import logo from "./missing.svg";\nexport default function App() {\n  return <img src={logo} alt="" />;\n}\n' };
  const r = await sandbox({ files, command: "build" });
  shape(r);
  assert.equal(r.exitCode, 1);
  assert.deepEqual([r.diagnostics[0].file, r.diagnostics[0].line], ["src/App.tsx", 1]);
  assert.match(r.diagnostics[0].message, /missing\.svg/);
});

test("the template alone builds into one self-contained page", async () => {
  const r = await sandbox({ files: {}, command: "build" });
  shape(r);
  assert.equal(r.ok, true, r.log);
  assert.equal(r.exitCode, 0);
  assert.ok(r.bytes < UNTL_APP_LIMIT, `${r.bytes} bytes`);
  assert.match(r.html, /^<!doctype html>/);
  assert.match(r.html, /<title>Untl app<\/title>/);
  assert.match(r.html, /var\(--untl-accent,#1c5a43\)/);
  assert.doesNotMatch(r.html, /<script[^>]+src=|<link[^>]+href=/i);
  assert.doesNotMatch(r.html, /untl\.records/);
});

test("a six-file app builds under 250 KB, with its title and the records mark when used", async () => {
  const files = fixture("six-file");
  files["src/app.json"] = JSON.stringify({ title: "Repair requests" });
  const r = await sandbox({ files, command: "build" });
  shape(r);
  assert.equal(r.ok, true, r.log);
  assert.ok(r.bytes < 250_000, `${r.bytes} bytes`);
  assert.match(r.html, /<title>Repair requests<\/title>/);

  const live = await sandbox({
    files: {
      "src/App.tsx":
        'import { useRecords } from "@/lib/untl";\nexport default function App() {\n  const { records } = useRecords();\n  return <p>{records.length}</p>;\n}\n',
    },
    command: "build",
  });
  assert.equal(live.ok, true, live.log);
  assert.match(live.html, /untl\.records/);
});

test("typecheck alone returns no page", async () => {
  const r = await sandbox({ files: fixture("six-file"), command: "typecheck" });
  shape(r);
  assert.equal(r.ok, true, r.log);
  assert.equal(r.html, undefined);
  assert.equal(r.bytes, undefined);
});

test("pack keeps the script and styles byte for byte", () => {
  const js = 'console.log("\\x3C/script> ok");';
  const css = ":root{--primary:var(--untl-accent,#123456)}.a{color:red}";
  const out = pack(`<!doctype html><html lang="en"><head><title>T</title><script type="module" crossorigin>${js}</script><style rel="stylesheet" crossorigin>${css}</style></head><body><div id="root"></div></body></html>`);
  const block = (id) => gunzipSync(Buffer.from(new RegExp(`id="${id}">([^<]*)<`).exec(out)[1], "base64")).toString();
  assert.equal(block("untl-js"), js);
  assert.equal(block("untl-css"), css);
  assert.match(out, /<style>:root\{--primary:var\(--untl-accent,#123456\)\}<\/style>/);
});


const LOCAL_ONLY = { skip: !!process.env.UNTL_SANDBOX_FUNCTION };

async function tinyCache() {
  const root = await mkdtemp(join(tmpdir(), "untl-pkg-test-"));
  const key = "c".repeat(128);
  const dir = join(root, "packages", key);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "tiny-date", version: "1.0.0", main: "index.js", types: "index.d.ts" }));
  await writeFile(join(dir, "index.js"), "export default { label: (d) => String(d) };\n");
  await writeFile(join(dir, "index.d.ts"), "declare const tiny: { label: (d: string) => string };\nexport default tiny;\n");
  return { root, key };
}

test("an approved package builds offline from the cache and is served as a vendor file", LOCAL_ONLY, async () => {
  const { root, key } = await tinyCache();
  try {
    const r = await runSandbox(
      {
        files: {
          "src/App.tsx":
            'import tinyDate from "tiny-date";\nexport default function App() { return <p>{tinyDate.label("today")}</p>; }\n',
        },
        command: "build",
        packages: [{ name: "tiny-date", version: "1.0.0", key }],
      },
      { packageCache: root },
    );
    shape(r);
    assert.equal(r.ok, true, r.log);
    assert.equal(r.vendor?.length, 1);
    assert.equal(r.vendor[0].name, "tiny-date");
    assert.equal(r.vendor[0].version, "1.0.0");
    assert.match(r.vendor[0].file, /^tiny-date@1\.0\.0-[0-9a-f]{64}\.js$/);
    assert.match(r.vendor[0].integrity, /^sha384-/);
    assert.ok(r.vendor[0].code.includes("__untlVendor"));
    assert.ok(r.html.includes(`<script src="/vendor/${r.vendor[0].file}" integrity="${r.vendor[0].integrity}" crossorigin="anonymous"></script>`), "the page loads the vendor file with SRI");
    assert.ok(!r.vendor[0].code.includes("import tinyDate"), "app code does not inline the package");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a package missing from the cache is refused and another project does not get it", LOCAL_ONLY, async () => {
  const { root, key } = await tinyCache();
  try {
    const files = {
      "src/App.tsx": 'import tinyDate from "tiny-date";\nexport default function App() { return <p>{tinyDate.label("x")}</p>; }\n',
    };
    const missing = await runSandbox(
      { files, command: "build", packages: [{ name: "tiny-date", version: "1.0.0", key: "d".repeat(128) }] },
      { packageCache: root },
    );
    shape(missing);
    assert.equal(missing.exitCode, 2);
    assert.match(missing.error, /not in the package cache/);
    // Without the package in its own lockfile, the same files do not build.
    const other = await runSandbox({ files, command: "build" }, { packageCache: root });
    shape(other);
    assert.equal(other.ok, false);
    assert.match(other.log, /TS2307|Cannot find module/);
    // A bad key in the request is refused before anything runs.
    const bad = await runSandbox({ files, command: "build", packages: [{ name: "tiny-date", version: "1.0.0", key: "../x" }] }, { packageCache: root });
    assert.equal(bad.exitCode, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a three.js scene builds under the page cap with three served as a vendor file", LOCAL_ONLY, async () => {
  const files = {
    "src/App.tsx": `import { Scene3D } from "@/kit/scene";
import { Mesh, BoxGeometry, MeshStandardMaterial, PlaneGeometry } from "three";
export default function App() {
  return <div className="h-[70svh]"><Scene3D build={(scene) => {
    const ground = new Mesh(new PlaneGeometry(40, 40), new MeshStandardMaterial({ color: "#9fb98a" }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
    const block = new Mesh(new BoxGeometry(3, 2, 3), new MeshStandardMaterial({ color: "#d8cbb8" }));
    block.position.y = 1; block.castShadow = true; scene.add(block);
  }} /></div>;
}`,
  };
  const r = await runSandbox({ files, command: "build" });
  shape(r);
  assert.equal(r.ok, true, r.log);
  assert.ok(r.bytes < 300_000, `${r.bytes} bytes is over the 300 KB page cap`);
  const three = r.vendor?.find((v) => v.name === "three");
  assert.ok(three, "three must be a separate vendor file");
  assert.equal(three.version, "0.187.0");
  assert.match(three.file, /^three@0\.187\.0-[0-9a-f]{64}\.js$/);
  assert.ok(r.html.includes(`<script src="/vendor/${three.file}" integrity="${three.integrity}" crossorigin="anonymous"></script>`));
  assert.ok(!r.html.includes("WebGLRenderer"), "three.js must not be inlined into the page");
});

test("a hosted-shaped build loads three.js from the runtime's pinned vendor file under the cap", LOCAL_ONLY, async () => {
  const manifest = JSON.parse(readFileSync(join(here, "..", "hosted-vendor.json"), "utf8")).three;
  const runtimeFile = readFileSync(join(here, "..", "..", "runtime", "vendor", manifest.file));
  assert.equal(createHash("sha256").update(runtimeFile).digest("hex"), manifest.sha256);
  assert.equal("sha384-" + createHash("sha384").update(runtimeFile).digest("base64"), manifest.integrity);
  const files = {
    "src/App.tsx": `import { Scene3D } from "@/kit/scene";
import { Mesh, BoxGeometry, MeshStandardMaterial, PlaneGeometry } from "three";
export default function App() {
  return <div className="h-[70svh]"><Scene3D build={(scene) => {
    const ground = new Mesh(new PlaneGeometry(40, 40), new MeshStandardMaterial({ color: "#9fb98a" }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
    const block = new Mesh(new BoxGeometry(3, 2, 3), new MeshStandardMaterial({ color: "#d8cbb8" }));
    block.position.y = 1; block.castShadow = true; scene.add(block);
  }} /></div>;
}`,
  };
  const r = await runSandbox({ files, command: "build", pinnedVendor: true }, { vendor: false });
  shape(r);
  assert.equal(r.ok, true, r.log);
  assert.ok(r.bytes < 300_000, `${r.bytes} bytes is over the 300 KB page cap`);
  assert.equal(r.vendor, undefined, "the hosted runtime already ships the pinned file");
  assert.ok(
    r.html.includes(`<script src="${manifest.url}" integrity="${manifest.integrity}" crossorigin="anonymous"></script>`),
    "the page loads the pinned vendor file with SRI",
  );
  assert.ok(!r.html.includes("WebGLRenderer"), "three.js must not be inlined into the page");
});

test("with vendor files off (hosted runtime) three.js stays inline and the page names no /vendor/ file", LOCAL_ONLY, async () => {
  const files = {
    "src/App.tsx": `import { Scene3D } from "@/kit/scene";
import { Mesh, BoxGeometry, MeshStandardMaterial } from "three";
export default function App() {
  return <div className="h-[70svh]"><Scene3D build={(scene) => {
    scene.add(new Mesh(new BoxGeometry(3, 2, 3), new MeshStandardMaterial({ color: "#d8cbb8" })));
  }} /></div>;
}`,
  };
  const r = await runSandbox({ files, command: "build" }, { vendor: false });
  shape(r);
  assert.equal(r.ok, true, r.log);
  assert.equal(r.vendor, undefined, "no vendor file: the hosted runtime could not serve it");
  assert.ok(!r.html.includes("/vendor/"), "the page must not point at a /vendor/ file");
  assert.ok(r.bytes < UNTL_APP_LIMIT, `${r.bytes} bytes is over the ${UNTL_APP_LIMIT} byte hosted app limit`);
});

test("table rows and typed calls feed ordinary React state alongside TableRow", async () => {
  const r = await sandbox({ files: fixture("table-state"), command: "build" });
  assert.equal(r.ok, true, r.log);
});

test("a blank root or crashing primary action returns a repair diagnostic instead of a page", async () => {
  const cases = [
    ["export default function App() { return null; }", /empty root/],
    [`import { useState } from "react";
      import { Button } from "@/components/ui/button";
      export default function App() {
        const [open, setOpen] = useState(false);
        if (open) throw new Error("incident dialog failed");
        return <main>
          <Button variant="outline">Help</Button>
          <Button onClick={() => setOpen(true)}>Declare incident</Button>
        </main>;
      }`, /incident dialog failed/],
  ];
  for (const [app, reason] of cases) {
    const r = await sandbox({ files: { "src/App.tsx": app }, command: "build" });
    assert.equal(r.exitCode, 1, r.log);
    assert.equal(r.html, undefined);
    assert.match(r.diagnostics[0].message, reason);
  }
});
