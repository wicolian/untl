import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "../src/editor/Markdown";

test("answers keep headings, lists, tables and code in order", () => {
  const blocks = parseBlocks(
    [
      "## How it runs",
      "",
      "The page runs in **your browser**.",
      "",
      "- the build runs in a sandbox",
      "- records save on the server",
      "",
      "| Part | Where |",
      "| --- | --- |",
      "| Page | Browser |",
      "| Build | Lambda |",
      "",
      "```",
      "const x = 1;",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["heading", "p", "list", "table", "code"],
  );
  const list = blocks[2];
  assert.ok(list.kind === "list" && !list.ordered && list.items.length === 2);
  const table = blocks[3];
  assert.ok(
    table.kind === "table" &&
      table.head.join("|") === "Part|Where" &&
      table.rows[1].join("|") === "Build|Lambda",
  );
  const code = blocks[4];
  assert.ok(code.kind === "code" && code.text === "const x = 1;");
});
