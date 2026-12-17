import test from "node:test";
import assert from "node:assert/strict";
import { originFromAddress } from "../src/embedOrigins";

test("a full page address is cut to its origin and bad addresses are refused", () => {
  assert.equal(
    originFromAddress("https://example.com/pricing?x=1#top"),
    "https://example.com",
  );
  assert.equal(
    originFromAddress("  https://Shop.Example.com:8443/cart  "),
    "https://shop.example.com:8443",
  );
  assert.equal(originFromAddress("http://localhost:5173/app"), "");
  assert.equal(originFromAddress("http://localhost:5173/app", false), "http://localhost:5173");
  assert.equal(originFromAddress("example.com/pricing"), "");
  assert.equal(originFromAddress("https://user@example.com/path"), "");
  assert.equal(originFromAddress("ftp://example.com"), "");
  assert.equal(originFromAddress("https://"), "");
});
