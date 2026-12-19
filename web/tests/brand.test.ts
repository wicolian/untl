import test from "node:test";
import assert from "node:assert/strict";
import { readBrand } from "../src/brandRead";

test("the page brand keeps only safe logo addresses and known modes", () => {
  const brand = readBrand(
    JSON.stringify({ name: "Acme", logo: "javascript:alert(1)", mode: "<script>", powered: false }),
  );
  assert.deepEqual(brand, { name: "Acme", logo: null, mode: "light", powered: false });
  for (const logo of [
    'https://acme.example/logo.png" onerror="x',
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    "http://acme.example/logo.png",
  ]) {
    assert.equal(readBrand(JSON.stringify({ name: "Acme", logo }))?.logo, null, logo);
  }
  assert.equal(
    readBrand(JSON.stringify({ name: "Acme", logo: "https://acme.example/logo.png" }))?.logo,
    "https://acme.example/logo.png",
  );
  assert.equal(readBrand("not json"), null);
  assert.equal(readBrand(JSON.stringify({ name: "" })), null);
});
