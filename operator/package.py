"""Package the Linux ARM64 operator separately from the public guest runtime."""
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED

root = Path(__file__).resolve().parent
out = Path('/tmp/untl-cloud')
out.mkdir(exist_ok=True)
with ZipFile(out/'operator.zip','w',compression=ZIP_DEFLATED) as bundle:
    bundle.write(root/'index.js','index.js')
    bundle.write(root/'domains.js','domains.js')
    bundle.write(root/'billing.js','billing.js')
    bundle.write(root/'builds.js','builds.js')
    bundle.write(root/'agui.js','agui.js')
    bundle.write(root/'voice.js','voice.js')
    bundle.write(root/'github.js','github.js')
    bundle.write(root/'guestpull.js','guestpull.js')
    bundle.write(root/'members.js','members.js')
    binary = root.parent/'target/aarch64-unknown-linux-musl/debug/untl'
    entry = ZipInfo('untl')
    entry.external_attr = 0o100755 << 16
    bundle.writestr(entry,binary.read_bytes(),compress_type=ZIP_DEFLATED)
    with ZipFile(out/'runtime.zip') as runtime:
        for name in runtime.namelist():
            if name.startswith('node_modules/') and not name.startswith(('node_modules/quickjs','node_modules/@jitl/')):
                bundle.writestr(name,runtime.read(name))
