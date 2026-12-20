"""Package the Linux ARM64 operator separately from the public guest runtime."""
import re
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED

root = Path(__file__).resolve().parent
out = Path('/tmp/untl-cloud')
out.mkdir(exist_ok=True)
with ZipFile(out/'operator.zip','w',compression=ZIP_DEFLATED) as bundle:
    # Every top-level module ships, so a new file cannot be left out by hand
    # (on 20 Dec sandbox.js was missing and the studio could not start).
    modules = sorted(p.name for p in root.glob('*.js'))
    for name in modules:
        bundle.write(root/name, name)
    # Fail the build if any shipped module requires a local file that is not in it.
    for name in modules:
        for wanted in re.findall(r"require\(\s*['\"]\./([^'\"]+)['\"]\s*\)", (root/name).read_text()):
            wanted = wanted if wanted.endswith(('.js', '.json')) else wanted + '.js'
            if wanted not in modules:
                raise SystemExit(f'operator package: {name} requires ./{wanted}, which is not shipped')
    binary = root.parent/'target/aarch64-unknown-linux-musl/debug/untl'
    entry = ZipInfo('untl')
    entry.external_attr = 0o100755 << 16
    bundle.writestr(entry,binary.read_bytes(),compress_type=ZIP_DEFLATED)
    with ZipFile(out/'runtime.zip') as runtime:
        for name in runtime.namelist():
            if name.startswith('node_modules/') and not name.startswith(('node_modules/quickjs','node_modules/@jitl/')):
                bundle.writestr(name,runtime.read(name))
