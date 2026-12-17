import test from "node:test";
import assert from "node:assert/strict";
import { describeChanges } from "../src/versions";

const base = {
  title: "Writing timer",
  model: "Nexus Auto",
  tokens: 10,
  html: "<!doctype html><html><body><h1>Start</h1><button>Save goal</button></body></html>",
};

test("describeChanges lists title, text and line changes from the code only", () => {
  const next = {
    ...base,
    title: "Writing timer v2",
    html: "<!doctype html><html><body><h1>Commencer</h1><button>Enregistrer</button></body></html>",
  };
  const changes = describeChanges(base, next);
  assert.ok(changes.some((line) => line.includes('Title changed from "Writing timer"')));
  assert.ok(changes.some((line) => line.includes('New text: "Commencer"')));
  assert.ok(changes.some((line) => line.includes('Removed text: "Start"')));
  assert.ok(changes.some((line) => line.includes("added") && line.includes("removed")));
  assert.deepEqual(describeChanges(base, base), ["No changes in the code."]);
});

test("describeChanges reads structured layout JSON and reports its changes", () => {
  const page = (theme: string, title: string) =>
    `<!doctype html><html><body><script type="application/json" id="untl-ui-v1">${JSON.stringify({
      version: "untl/ui-v1",
      title,
      theme,
      blocks: ["summary"],
    })}</script></body></html>`;
  const changes = describeChanges(
    { ...base, title: "Layout", html: page("forest", "Summary") },
    { ...base, title: "Layout", html: page("ink", "Table") },
  );
  assert.ok(changes.some((line) => line.includes('New text: "Table"')));
  assert.ok(changes.some((line) => line.includes('Removed text: "Summary"')));
  assert.ok(changes.some((line) => line.includes('New text: "title: Table"')));
  assert.ok(!changes.includes("Code changed, with no visible text or title change."));
});
