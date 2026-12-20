// Run after editing a POC or updating the kit: npm ci --prefix sandbox/template && node scripts/build-poc.mjs
// Ship the sandbox's self-contained pages. Only the public column descriptions and
// prospect vary at creation time. Rust supplies those in the page and in src/untl-poc.json.
import { readFile, writeFile } from "node:fs/promises";
import { runSandbox } from "../sandbox/run.mjs";

const root = new URL("../src/templates/starters/poc/", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");
for (const name of ["dashboard", "approval", "integration"]) {
  const files = {
    "src/App.tsx": await read(name + ".tsx"),
    "src/Workspace.tsx": await read("Workspace.tsx"),
    "src/untl-poc.json": "{}",
    "src/app.json": JSON.stringify({ title: "POC" }),
  };
  const result = await runSandbox(
    { command: "build", files },
    { vendor: false },
  );
  if (!result.ok)
    throw new Error(result.log + JSON.stringify(result.diagnostics));
  await writeFile(new URL(name + ".html", root), result.html);
  console.log(name, result.bytes);
}
