# Packages: the vetted package gate

The builder can ask for an npm package that is not in the fixed kit, and the server decides whether it is safe. Nobody installs a package by hand and the build sandbox still has no network.

## How it works

1. The builder calls the tool `add_package { "name": "dayjs", "version": "optional", "reason": "dates" }`.
2. The server (not the sandbox) resolves the package and its transitive dependencies from `https://registry.npmjs.org` only (resolved, checked against the private and metadata address block list, pinned, no redirects) and reads weekly download counts from npm's official downloads API (`https://api.npmjs.org`).
3. Every package in the tree must pass the same rules:

| Rule | Default |
| --- | --- |
| Valid npm name, not on the deny list (`UNTL_PACKAGE_DENY`, comma separated) | no list |
| Published at least 30 days ago (`UNTL_PACKAGE_MIN_AGE_DAYS`) | 30 |
| At least 1,000 weekly downloads (`UNTL_PACKAGE_MIN_DOWNLOADS`); a low-download name one edit away from a popular package is refused as typosquat-like | 1,000 |
| No lifecycle install scripts (`preinstall`, `install`, `postinstall`, `prepare`); `hasInstallScript` also refuses | refused |
| Permissive licence: MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, MPL-2.0, 0BSD, Unlicense | refused otherwise |
| No high or critical advisory from the npm advisory bulk API (`registry.npmjs.org/-/npm/v1/security/advisories/bulk`) | refused |
| Tarball sha512 matches the registry integrity, size caps per package and per project (`UNTL_PACKAGE_MAX_BYTES`, `UNTL_PACKAGE_MAX_PROJECT_BYTES`); no file is ever written past the cap | 80 MB package, 200 MB project |
| Nothing bundled: a tarball with a `node_modules/` folder or a `bundleDependencies` list carries code the gate never checked | refused |
| Dependency names follow the same lowercase npm rule as the sandbox (no path tricks) | refused otherwise |
| The advisory answer must be readable; a network error or an unreadable answer refuses the package (fail closed) | refused |

4. Approved packages enter the content-addressed cache (`UNTL_PACKAGE_CACHE`, default `.untl/packages`): `tarballs/<sha512 hex>.tgz` and `packages/<sha512 hex>/`. The package is pinned in the project's lockfile (stored with the project source), so another workspace's project never gets it unless it was added there too.
5. The build sandbox receives the project's pinned packages and links them from the cache only. It still installs nothing and has no network. Imports of approved packages (and of three.js from the kit) are served as separate content-addressed vendor files (see [Build sandbox](sandbox.md)).

A refusal is one line and names an alternative already in the kit where one fits, for example `date-fns is already in the kit.` or `The kit already has SVG charts: BarChart, LineChart, DonutChart, ShareBar and Pace from @/kit/charts.` The build steps show the approval: `Added dayjs@1.11.13 (checked: age, downloads, no install scripts, advisories clean, MIT)`.

## Where it is available

`add_package` is offered only when the build sandbox runs on the same machine as the server and can read its package cache (`UNTL_SANDBOX_CLI`, the default). With the hosted sandbox Lambda (`UNTL_SANDBOX_FUNCTION`), a sandbox container (`UNTL_SANDBOX_URL`) or `UNTL_PACKAGE_BUCKET` set, the builder is told packages are not available here, the tool is not in its list, and a call is refused in one line. Vendor files are split out only when this server also serves the app pages (no `UNTL_GUEST_ORIGIN`); otherwise packages stay inline in the page. On the hosted runtime three.js is not inlined: the runtime ships the pinned build at `/vendor/three@0.187.0-<sha256>.js` and a hosted build loads it from there when `UNTL_SANDBOX_KIT` contains `three` (see [Build sandbox](sandbox.md)). three.js and `Scene3D` are offered only when the sandbox has them: a local sandbox is read from its template, a hosted image says so in `UNTL_SANDBOX_KIT=three` (set only after that image is deployed).

## Hosted adapter

`src/packages.rs` defines the `PackageCache` trait. `LocalCache` is implemented. `HostedS3Cache` documents the hosted layout and fails closed until wired:

- S3: `s3://<bucket>/packages/sha512/<key>.tgz` (the verified tarball) and `s3://<bucket>/packages/sha512/<key>/...` (the unpacked package).
- Sandbox mount: the sandbox image downloads each request's `packages` keys into a read-only folder at `/opt/untl/packages/sha512` and runs with `UNTL_PACKAGE_CACHE=/opt/untl/packages/sha512`.

## Tests

`src/packages.rs` uses a local fake registry (no live npm): install scripts refused, advisory-flagged version refused, tarball hash mismatch refused, young/low-download/typosquat packages refused, transitive install script refused, deny list, licence and size caps refused. `sandbox/test/contract.test.mjs` proves an approved package builds offline from the cache, a missing package is refused, another project does not get it, and a three.js scene builds under the 300 KB page cap with three as a vendor file. `src/builder/tests.rs` proves package isolation between workspaces.
