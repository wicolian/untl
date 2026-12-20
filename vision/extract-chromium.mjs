// Build-time step for vision/Dockerfile: unpack the @sparticuz/chromium arm64
// pack into /opt/chromium so the browser starts without extracting at runtime.
// The Lambda base image has no tar binary, so this reads the small ustar
// archives directly (regular files and folders only).
import { brotliDecompressSync } from "node:zlib";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const archive = process.argv[2] || "/tmp/chromium-pack.tar";
const out = process.argv[3] || "/opt/chromium";
const pack = "/tmp/chromium-pack";

function untar(bytes, dest) {
  let at = 0;
  while (at + 512 <= bytes.length) {
    const header = bytes.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 48);
    const mode = parseInt(header.subarray(100, 108).toString("utf8").replace(/\0.*$/s, "").trim() || "644", 8);
    const body = bytes.subarray(at + 512, at + 512 + size);
    const target = join(dest, name);
    if (type === "5") mkdirSync(target, { recursive: true });
    else if (type === "0" || type === "\0" || type === " ") {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body, { mode: mode & 0o777 });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

mkdirSync(pack, { recursive: true });
untar(readFileSync(archive), pack);
mkdirSync(join(out, "al2023"), { recursive: true });
mkdirSync(join(out, "fonts"), { recursive: true });
const br = (name) => brotliDecompressSync(readFileSync(join(pack, name)));
writeFileSync(join(out, "chromium"), br("chromium.br"), { mode: 0o755 });
untar(br("al2023.tar.br"), join(out, "al2023"));
untar(br("swiftshader.tar.br"), out);
untar(br("fonts.tar.br"), join(out, "fonts"));
writeFileSync(
  join(out, "fonts", "fonts.conf"),
  `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <dir>${join(out, "fonts", "fonts")}</dir>\n  <cachedir>/tmp/fonts-cache/</cachedir>\n</fontconfig>\n`,
);
rmSync(pack, { recursive: true, force: true });
