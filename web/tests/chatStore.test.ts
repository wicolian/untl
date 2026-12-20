import assert from "node:assert/strict";
import test from "node:test";
import { mergeChat, messageTurn } from "../src/chatStore";

test("reopening chat interleaves versions and questions and keeps one current answer per id", () => {
  const cached = { id: 1, at: 10, question: "How many trails?", answer: "Two." };
  const turns = mergeChat(
    [messageTurn(cached), messageTurn({ ...cached, id: 2, at: 30 })],
    [{ id: "1", at: 20, answer: "Updated the list." }, messageTurn({ ...cached, answer: "Three." })],
  );
  assert.deepEqual(turns.map(t => [t.id, t.markdown ?? t.answer]), [
    ["m1", "Three."],
    ["1", "Updated the list."],
    ["m2", "Two."],
  ]);
});
