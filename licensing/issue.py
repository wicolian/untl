#!/usr/bin/env python3
"""Run on the issuer's machine only. Requires Python 3 and OpenSSL 3."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

ROOT = Path.home() / ".config" / "untl-nexus" / "licensing"
KEY = ROOT / "issuer.pem"
PUBLIC = Path(__file__).with_name("issuer.der")


def main():
    parser = argparse.ArgumentParser(description="Issue an offline Untl license.")
    parser.add_argument("--company", required=True)
    parser.add_argument("--days", required=True, type=int)
    parser.add_argument("--output", help="New filename within the issuer directory")
    args = parser.parse_args()

    company = args.company.strip()
    if not (1 <= len(company.encode()) <= 200 and company.isprintable()):
        parser.error("Provide a printable company name of up to 200 bytes.")
    if not 1 <= args.days <= 3650:
        parser.error("Choose a term between 1 and 3650 days.")
    license_id = str(uuid.uuid4())
    name = args.output or f"{license_id}.license"
    if name != Path(name).name or not name.endswith(".license"):
        parser.error("Use a filename ending in .license without a directory.")

    os.umask(0o077)
    for path in (ROOT, KEY):
        if path.is_symlink() or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
            parser.error("The issuer directory and private key must be private to this user.")
    public = subprocess.check_output(
        ["openssl", "pkey", "-in", KEY, "-pubout", "-outform", "DER"]
    )
    if PUBLIC.read_bytes() != public:
        parser.error("Issuer key does not match the public key in this release.")

    issued = int(time.time())
    claims = {
        "product": "untl-self-host-v1",
        "company": company,
        "license_id": license_id,
        "issued_at": issued,
        "expires_at": issued + args.days * 86400,
    }
    payload = json.dumps(claims, separators=(",", ":"), ensure_ascii=False).encode()
    # OpenSSL needs a seekable input for one-shot Ed25519 signing.
    with tempfile.NamedTemporaryFile(dir=ROOT) as message:
        message.write(payload)
        message.flush()
        signature = subprocess.check_output(
            ["openssl", "pkeyutl", "-sign", "-inkey", KEY, "-rawin", "-in", message.name]
        )
    if len(signature) != 64:
        parser.error("Unexpected Ed25519 signature size.")

    with (ROOT / name).open("xb") as out:
        out.write(payload + b"\n" + signature.hex().encode() + b"\n")
    print(f"Issued {name} in the private issuer directory. Term: {args.days} days.")


if __name__ == "__main__":
    main()
