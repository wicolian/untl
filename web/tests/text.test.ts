import assert from "node:assert/strict";
import test from "node:test";
import { clipUnits, firstGlyph, utf8Size } from "../src/text";
import { draftManifest } from "../src/manifest";
import { importTemplate } from "../src/template";

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const units = (s: string) => s.length;

test("clipping text keeps emoji whole and never splits a surrogate pair", () => {
  assert.equal(clipUnits("plain", 10), "plain");
  assert.equal(clipUnits("abcdef", 3), "abc");
  assert.equal(clipUnits("😀😀😀", 5), "😀😀");
  assert.equal(clipUnits("a😀b", 2), "a");
  assert.equal(units(clipUnits("a😀b", 2)), 1);
  assert.equal(loneSurrogate.test(clipUnits("x".repeat(78) + "😀tail", 79)), false);
  assert.equal(clipUnits("abc", 0), "");
  assert.equal(firstGlyph("🚀 Rocket"), "🚀");
  assert.equal(firstGlyph(""), "");
  assert.equal(utf8Size("é"), 2);
  assert.equal(utf8Size("😀"), 4);
});

test("workflow and template titles stay within the limit without broken emoji", () => {
  const source = {
    id: "s",
    name: "a".repeat(78) + "😀tail",
    createdAt: 1,
    items: [{ id: "1", title: "Alpha", detail: "", team: "A" }],
  };
  const now = +new Date(2026, 11, 17, 12, 0);
  const draft = draftManifest("review with Maya, close tomorrow at 6pm", source, now);
  assert.equal(loneSurrogate.test(draft.title), false);
  assert.ok(units(draft.title) <= 80);
  const imported = importTemplate(
    JSON.stringify({
      format: "untl/v1",
      kind: "checkin",
      people: 1,
      reviewsPerItem: 1,
      rubric: [],
      durationMinutes: 60,
      topN: 1,
    }),
    source,
    now,
  );
  assert.equal(loneSurrogate.test(imported.title), false);
  assert.ok(units(imported.title) <= 80);
});
