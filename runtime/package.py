"""Build the Lambda zip from locked packages and the already built guest client."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
WEB = ROOT.parent / "web/dist"
DEST = Path("/tmp/untl-cloud/runtime.zip")


def files():
    for name in ("index.js", "stock.js", "stock-action.js", "rehearse.js", "domain.js", "embed.js", "dynamo.js", "sandbox.js", "vm.js"):
        yield ROOT / name, name
    if not (WEB / "index.html").is_file():
        raise SystemExit("Build web/dist before packaging.")
    for file in sorted(WEB.rglob("*")):
        if file.is_symlink():
            raise SystemExit("Unexpected symlink in web build.")
        if file.is_file():
            yield file, "static/" + file.relative_to(WEB).as_posix()
    lock = json.loads((ROOT / "package-lock.json").read_text())["packages"]
    for name, package in sorted(lock.items()):
        if not name or package.get("dev"):
            continue
        folder = ROOT / name
        if folder.is_symlink() or json.loads((folder / "package.json").read_text())["version"] != package["version"]:
            raise SystemExit("Install locked dependencies with npm ci.")
        for file in sorted(folder.rglob("*")):
            local = file.relative_to(folder)
            if not file.is_file() or "node_modules" in local.parts:
                continue
            if file.is_symlink():
                raise SystemExit("Unexpected dependency symlink.")
            if file.suffix in (".js", ".cjs", ".mjs", ".wasm", ".json") or file.name.startswith(("LICENSE", "NOTICE")):
                yield file, file.relative_to(ROOT).as_posix()


def build(archive):
    with ZipFile(archive, "w") as bundle:
        for file, name in files():
            info = ZipInfo(name)
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, file.read_bytes(), compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    if sys.argv[1:] == ["--test"]:
        with tempfile.TemporaryDirectory(prefix=".package-", dir=ROOT) as temp:
            archive = Path(temp) / "runtime.zip"
            build(archive)
            with ZipFile(archive) as bundle:
                bundle.extractall(temp)
            subprocess.run(["node", "--test", "test.cjs"], cwd=ROOT, check=True,
                           env={**os.environ, "RUNTIME_TEST_ROOT": temp})
    else:
        DEST.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=DEST.parent) as temp:
            archive = Path(temp) / "runtime.zip"
            build(archive)
            archive.replace(DEST)
        print(f"{DEST} ({DEST.stat().st_size:,} bytes)")
