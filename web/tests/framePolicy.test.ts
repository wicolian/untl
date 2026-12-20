import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { FRAME_ALLOW, FRAME_SANDBOX } from "../src/framePolicy";

test("the app preview frame allows pointer lock and never same-origin or top navigation", () => {
  const tokens = FRAME_SANDBOX.split(/\s+/);
  assert.ok(tokens.includes("allow-scripts"));
  assert.ok(tokens.includes("allow-forms"));
  assert.ok(tokens.includes("allow-pointer-lock"));
  assert.ok(!tokens.includes("allow-same-origin"));
  assert.ok(!tokens.includes("allow-top-navigation"));
  assert.match(FRAME_ALLOW, /(?:^|;\s*)pointer-lock(?:;|$)/);
  assert.match(FRAME_ALLOW, /camera 'none'/);
});

test("the published embed frame lets a first-person app lock the pointer", () => {
  const source = readFileSync(new URL("../public/untl.js", import.meta.url), "utf8");
  let defined: (new () => { connectedCallback(): void }) | undefined;
  const attrs: Record<string, string> = {};
  const frame = {
    style: { cssText: "" },
    setAttribute(name: string, value: string) {
      attrs[name] = value;
    },
  };
  class FakeElement {
    style = { cssText: "" };
    textContent = "";
    getAttribute(name: string) {
      return name === "app-id" ? "a".repeat(64) : null;
    }
    replaceChildren(child: unknown) {
      assert.equal(child, frame);
    }
  }
  const context = vm.createContext({
    HTMLElement: FakeElement,
    customElements: { get: () => undefined, define: (_name: string, cls: typeof defined) => (defined = cls) },
    document: { createElement: (tag: string) => (assert.equal(tag, "iframe"), frame) },
  });
  vm.runInContext(source, context);
  assert.ok(defined, "the embed element is registered");
  const instance = new defined!();
  instance.connectedCallback();
  const sandbox = (attrs.sandbox || "").split(/\s+/);
  assert.ok(sandbox.includes("allow-scripts"));
  assert.ok(sandbox.includes("allow-pointer-lock"));
  assert.ok(!sandbox.includes("allow-top-navigation"));
  assert.equal(attrs.allow, "pointer-lock");
});
