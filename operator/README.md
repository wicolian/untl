# Hosted Studio

The public Studio and demo run the same Rust router as a self-hosted operator. The demo creates a separate 24-hour workspace with a random account. It starts empty. The hosted signup uses email and a password. Email ownership, recovery, organization SSO and billing are outside the current preview.

The HTTP API routes guest reads and actions to the guest Lambda. A separate role and Lambda handle workspace requests. Only the configured app and demo domains can reach that handler. The browser uses a host-only Secure, HttpOnly session cookie. The guest runtime has no permission to read operator records.

For each request the handler uses the hash of the session handle to find the account partition, then invokes the signed-license operator in a private temporary directory. Rust checks the account session inside that workspace. Changes commit as versioned, compressed DynamoDB chunks with an atomic conditional write. Concurrent conflicting saves return 409. A workspace can contain up to nine 340 KB compressed chunks and 32 MB before compression. This storage design favors small workspaces. It reads an entire workspace per request. Load-test the largest real workloads before adopting it for large organizations.

Demo sessions and records expire after one day. Deletion via TTL can lag. Access is checked independently of physical deletion. Custom guest links grant access to anyone with the link and show the full approved projection. Keep confidential data out of custom public links.

## Package

From a Linux ARM64 build machine with a musl toolchain, stable Rust, Node 22 and Python 3, build the web and guest artifacts and then the operator.

```sh
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test && npm run package)
cargo build --locked --target aarch64-unknown-linux-musl
python3 operator/package.py
```

The package contains a static executable and the Node handler. It does not include a license, credentials or database. The hosted operator reads an issued license from the string attribute `value` of the `operator-license` record in its private workspace table. Populate this after provisioning from a licensed operator account. Do not put its contents in Terraform variables, logs or Git.

The public endpoint does not expose the Slack bridge. The private bot service restricts requests to a designated user in a designated self-DM. The Rust relay invokes the studio through IAM. For natural language apps the relay asks for metadata, generates the draft through its local model connection and submits the draft after approval. The model key stays on the relay. Saved skills bypass generation.
