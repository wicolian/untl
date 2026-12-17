import test from "node:test";
import assert from "node:assert/strict";
import {
  AppFileError,
  parseAppFile,
  themeCss,
  writeAppFile,
} from "../src/appFile";

const html =
  '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Relief desk</title>\n</head>\n<body>\n<h1>Relief desk</h1>\n</body>\n</html>';

test("app file parse and write are stable and the theme sets CSS variables", () => {
  const file = writeAppFile({
    title: "Relief desk",
    html,
    server: "function handle(input, state) { return {state: state, output: {}}; }",
    steps: [],
    aiLimit: 200,
    theme: {
      accent: "#1c5a43",
      background: "#f6f5f2",
      surface: "#ffffff",
      text: "#1b1a17",
      radius: 12,
      font: "system",
    },
    assistant: null,
    embed: { origins: ["https://example.com"] },
  });
  const parts = parseAppFile(file);
  assert.equal(parts.title, "Relief desk");
  assert.equal(parts.theme?.accent, "#1c5a43");
  assert.deepEqual(parts.embed, { origins: ["https://example.com"] });
  assert.match(parts.server, /function handle/);
  assert.equal(writeAppFile(parts), file);
  assert.match(themeCss(parts.theme!), /--untl-accent:#1c5a43/);
  assert.match(themeCss(parts.theme!), /--untl-radius:12px/);
});

test("app file refusals name the key and what is allowed", () => {
  const file = writeAppFile({
    title: "Desk",
    html,
    server: "",
    steps: [],
    aiLimit: 200,
    theme: null,
    assistant: null,
    embed: null,
  });
  const unknown = file.replace('"aiLimit": 200', '"aiLimit": 200,\n  "wat": 1');
  assert.throws(() => parseAppFile(unknown), (e: unknown) => {
    assert.ok(e instanceof AppFileError);
    assert.match((e as Error).message, /wat/);
    assert.match((e as Error).message, /Allowed keys/);
    return true;
  });
  const colour = file.replace('"title": "Desk"', '"title": "Desk",\n  "theme": {"accent": "#12345"}');
  assert.throws(() => parseAppFile(colour), /theme\.accent/);
  const origin = file.replace(
    '"steps": [],',
    '"steps": [],\n  "embed": {"origins": ["http://example.com"]},',
  );
  assert.throws(() => parseAppFile(origin), /embed\.origins/);
});

test("a plain html file without the block still parses", () => {
  const parts = parseAppFile(html);
  assert.equal(parts.title, "Relief desk");
  assert.equal(parts.html, html);
  assert.equal(parts.server, "");
});
