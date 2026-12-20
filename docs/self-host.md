# Self-host Untl

Run Untl inside your own cloud or data centre: GCP, Azure, AWS, on-prem Kubernetes or one VM. Your workspaces, apps, results and generated code stay on your servers. The only traffic that leaves your network is the model call that builds or edits an app, to the model provider you choose.

Untl ships as one container image (linux/amd64 and linux/arm64) with two roles:

| Role | What it runs | Network |
| --- | --- | --- |
| `server` | The Untl server (Rust), the web app, SQLite storage (or Postgres, see [High availability](#high-availability-several-servers-on-postgres)), guest links, app server functions (QuickJS, one process per call) | Your users reach it; it reaches the model provider |
| `sandbox` | The app build sandbox (`sandbox/server.mjs`): type check and bundle of generated code | Only the server reaches it; it reaches nothing |

```
           self-host                                      Untl cloud (AWS)
  ┌──────────────────────────────────┐        ┌─────────────────────────────────────┐
  │  your users                      │        │  users                              │
  │     │ HTTPS (your proxy/ingress) │        │     │ API Gateway                   │
  │  ┌──▼───────────────┐            │        │  ┌──▼──────────────┐  ┌───────────┐ │
  │  │ untl server      │──model────────▶ provider │ studio Lambda   │─▶│ DynamoDB  │ │
  │  │ web app + SQLite │            │        │  │ (same Rust)     │  └───────────┘ │
  │  │ volume /data     │            │        │  └──┬──────────────┘                │
  │  └──┬───────────────┘            │        │     │ lambda:Invoke                 │
  │     │ HTTP :8080 (internal only) │        │  ┌──▼──────────────┐                │
  │  ┌──▼───────────────┐            │        │  │ untl-sandbox-v1 │ Firecracker    │
  │  │ sandbox          │ no egress  │        │  │ Lambda microVM  │ microVM        │
  │  └──────────────────┘            │        │  └─────────────────┘                │
  └──────────────────────────────────┘        └─────────────────────────────────────┘
```

The server picks the sandbox like this: `UNTL_SANDBOX_FUNCTION` set means the AWS Lambda (Untl cloud, unchanged), `UNTL_SANDBOX_URL` set means the sandbox container (self-host), neither means a local child process (a developer machine, or the image on its own).

## What you need

- A signed Untl license file for your company ([licensing](../licensing/README.md)). Untl does not start without it. It is checked offline.
- Optional, for the AI app builder: a Nexus Auto (Fireworks) key. Without one, templates, saved skills and custom HTML still work, and each person can add their own key in the UI under **Settings, Model keys** (OpenRouter, OpenAI, Anthropic, Gemini or Vercel AI Gateway).
- Docker 24+ with Compose v2, or Kubernetes 1.27+ with Helm 3.

## Five-minute quickstart (Docker Compose)

```sh
git clone https://github.com/wicolian/untl && cd untl
cp deploy/docker/env.example .env
# Edit .env: UNTL_LICENSE_PATH=/absolute/path/to/your.license, and UNTL_FIREWORKS_KEY if you have one.
sudo chown 10001 /absolute/path/to/your.license && sudo chmod 0400 /absolute/path/to/your.license
docker compose up -d --build
```

Open http://localhost:4317 and create the first account: that account owns its workspace. The first `--build` compiles Untl from source (about 4 to 10 minutes on 4 cores); later starts take seconds. To use a prebuilt image set `UNTL_IMAGE` in `.env` and run `docker compose up -d` without `--build`.

Check it:

```sh
docker compose ps                         # both services healthy
curl -s http://localhost:4317/api/health  # {"ok":true}
```

Compose listens on 127.0.0.1 only. Put your TLS reverse proxy (Caddy, nginx, a cloud load balancer) in front of it, or set `UNTL_BIND=0.0.0.0` on a private network. Untl accepts browser calls only from its own address, so serve it under one host name.

## Kubernetes (Helm)

Build or import the image into your registry (Untl does not publish one yet):

```sh
docker buildx build --platform linux/amd64,linux/arm64 -t registry.example.com/untl:0.1.0 --push .
```

Create the secrets and install:

```sh
kubectl create namespace untl
kubectl -n untl create secret generic untl-license --from-file=license=/path/to/your.license
kubectl -n untl create secret generic untl-model --from-literal=fireworks-key="$FIREWORKS_KEY"   # optional
helm install untl deploy/helm/untl -n untl \
  --set image.repository=registry.example.com/untl --set image.tag=0.1.0 \
  --set license.existingSecret=untl-license \
  --set modelKey.existingSecret=untl-model \
  --set ingress.enabled=true --set ingress.className=nginx \
  --set ingress.host=untl.example.com --set ingress.tls.enabled=true --set ingress.tls.secretName=untl-tls \
  --set-string 'ingress.annotations.nginx\.ingress\.kubernetes\.io/proxy-body-size=8m' \
  --set 'extraEnv[0].name=UNTL_SIGNUP_DOMAINS' --set 'extraEnv[0].value=example.com'
```

Sign-up: the image sets `UNTL_SIGNUP=first`, so only the first account can sign up. Others need an
email domain in `UNTL_SIGNUP_DOMAINS` (comma list), or `UNTL_SIGNUP=open`. Every account can spend the
server's model key, so on a public ingress also put an authenticating proxy in front (for example
oauth2-proxy). Do not set `UNTL_TAILNET_LOGIN` here: it trusts a header any client can send once the
server listens beyond loopback, so the server refuses to start with it.

The nginx `proxy-body-size` annotation matters: the ingress-nginx default (1 MB) refuses larger app
imports and edits, which Untl accepts up to 8 MB.

Main values (`deploy/helm/untl/values.yaml`):

| Value | Default | Meaning |
| --- | --- | --- |
| `image.repository`, `image.tag` | `untl`, `local` | The image |
| `license.existingSecret` / `license.value` | | Required. Secret with key `license`, or the file contents |
| `modelKey.existingSecret` / `modelKey.value` | | Optional Nexus Auto key (Secret key `fireworks-key`) |
| `persistence.size`, `persistence.storageClass` | `5Gi`, cluster default | SQLite volume (ReadWriteOnce). Kept on `helm uninstall`. Not used with `database` |
| `database.existingSecret` / `database.url` | | Postgres storage for several replicas ([High availability](#high-availability-several-servers-on-postgres)) |
| `server.replicas` | `1` | More than 1 needs `database` |
| `ingress.*` | off | Host, class, TLS secret, annotations |
| `server.resources`, `sandbox.resources` | see file | Requests and limits |
| `sandbox.replicas`, `sandbox.concurrency` | `1`, `1` | Build capacity: replicas x concurrency builds at once |
| `sandbox.runtimeClassName` | empty | For example `gvisor` (see below) |
| `networkPolicy.enabled` | `true` | Sandbox: no egress, ingress only from the server |
| `server.egress.restrict`, `server.egress.httpsCidrs` | `false` | Limit the server to DNS, the sandbox and HTTPS to these ranges |

With SQLite (the default) the server runs as one replica with the `Recreate` strategy, because SQLite lives on one volume; the chart refuses `server.replicas` above 1. For several replicas, see [High availability](#high-availability-several-servers-on-postgres). NetworkPolicy needs a CNI that enforces it (Calico, Cilium, GKE Dataplane V2, AKS with Azure or Calico policy, kind 0.24+). Without one (for example EKS VPC CNI without the network policy agent) the sandbox can reach the network. `helm install` prints a one-line check; run it. On top of that, a sandbox `runtimeClassName` such as `gvisor` is recommended.

Without an ingress: `kubectl -n untl port-forward svc/untl 4317:80` and open http://localhost:4317.

## High availability (several servers on Postgres)

By default Untl stores everything in one SQLite file, so exactly one server runs. Set
`UNTL_DATABASE_URL` to a Postgres database and several servers can run behind one load
balancer: when one server stops (a crash, a node drain, a rolling upgrade), the others keep
serving. Without `UNTL_DATABASE_URL` nothing changes.

### How it works

Postgres holds the database, and Postgres is the source of truth. Each server keeps the same
SQLite database as before, but only as a local copy (a cache in `/data`). One write lock for the
whole cluster (a Postgres advisory lock) lets one server at a time run a request:

1. The server takes the lock and reads the newest version. If another server wrote since, it
   fetches the changed database pages into its copy.
2. It runs the request on its copy: the same SQL and the same one-writer-at-a-time order as a
   single server.
3. It sends the pages that the request changed to Postgres and commits. The version update is
   fenced: Postgres refuses it unless the stored version is still the one this server read, so a
   server can never overwrite a change it did not see.

A busy server keeps the lock while more of its own requests wait, for 20 ms at most, then lets
another server have a turn. An idle server gives it back at once. A failure after step 2 marks the
local copy stale, and the server loads it again from Postgres. Postgres never keeps half a request.

What this gives and does not give:

- **Same guarantees as one server.** Requests run one at a time in one order (serializable).
  Sessions, sign-in rate limits and the per-app read, function and record limits live in the shared
  database, so every server sees the same values.
- **Availability, not more throughput.** One server writes at a time, as with SQLite. A second
  server lets you lose or replace one without downtime. It does not make the cluster faster (see
  the sizing table).
- **Postgres stores SQLite pages, not tables.** You cannot query Untl's data with SQL in Postgres.
  To look at the data or take a copy, use `untl --export-sqlite FILE` (below).
- **Background sweeps run on one server.** Expiry, archive clean-up, CRM checks and Slack alerts
  run only on the server that holds a leader lease (a second advisory lock). When that server
  stops, another one takes the lease within a few seconds (the log says
  `this server now runs the background sweeps`).

### Set it up

You need Postgres 14 or newer (tested with 17), reachable from every server with low latency (the
same zone), and with its own high availability: a managed Postgres with failover (RDS, Cloud SQL,
Azure Database for PostgreSQL) or Patroni. Untl makes the server tier highly available; Postgres
availability is yours. Create a database and a user that owns it:

```sql
CREATE USER untl WITH PASSWORD '...';
CREATE DATABASE untl OWNER untl;
```

Untl creates its schema (`untl`, or `UNTL_DATABASE_SCHEMA`) and two tables on first start, under
the lock, so servers that start together do not race.

Every server needs the same `UNTL_CONNECTORS_KEY` (the key that seals saved connection secrets,
64 hexadecimal characters, for example `openssl rand -hex 32`). With `UNTL_DATABASE_URL` set, the
server refuses to start without it, because a key file on one server's disk would not open
secrets that another server saved.

**Kubernetes (Helm).** Create the secret and set `database` and `server.replicas`:

```sh
kubectl -n untl create secret generic untl-database \
  --from-literal=url='postgres://untl:PASSWORD@pg.example.internal:5432/untl?sslmode=require'
helm upgrade --install untl deploy/helm/untl -n untl --reuse-values \
  --set database.existingSecret=untl-database --set server.replicas=2
```

With `database` set the chart runs `server.replicas` pods with a rolling update (one new pod
before an old one stops), a PodDisruptionBudget, soft anti-affinity across nodes, an `emptyDir`
for each pod's local copy (`database.cacheSize`) instead of the volume, and makes one
`UNTL_CONNECTORS_KEY` Secret (`<release>-connectors`, kept on uninstall) unless you name one in
`database.connectorsKey.existingSecret`. It turns on sticky sessions: `sessionAffinity: ClientIP`
on the Service and cookie affinity on ingress-nginx (`server.stickySessions`), because the
progress of an app build lives in the server that runs it. For another ingress controller, turn on
its own session affinity. With `server.egress.restrict`, list your Postgres in
`server.egress.postgresCidrs`. For a Postgres with a private CA, put the CA in a Secret (key
`ca.crt`) and set `database.caSecret`.

**Docker Compose.** `deploy/docker/compose.ha.yaml` runs Postgres 17, two servers and nginx with
`ip_hash` in front:

```sh
cp deploy/docker/env.example .env
# set UNTL_LICENSE_PATH, and add UNTL_PG_PASSWORD=... and UNTL_CONNECTORS_KEY=$(openssl rand -hex 32)
docker compose -f deploy/docker/compose.ha.yaml --env-file .env up -d --build
```

That file is an example on one host. For production, use a managed or replicated Postgres and
put the servers on different hosts.

**TLS to Postgres.** Without `sslmode` in the connection string the server tries TLS and falls
back to plain text; `sslmode=require` requires TLS and checks the certificate against the
system's CA list plus `UNTL_DATABASE_CA_FILE` (a PEM file); `sslmode=disable` turns TLS off.

### Move from SQLite to Postgres

1. Stop the single server and copy `/data/state.sqlite3` and `/data/connectors.key` out of its
   volume (see [Backup and restore](#backup-and-restore)).
2. Upload the database into the empty Postgres once. It refuses if the schema already holds data,
   and it does not change the file:

   ```sh
   docker run --rm -e UNTL_LICENSE_FILE=/run/license -v /path/to/your.license:/run/license:ro \
     -e UNTL_DATABASE_URL='postgres://...' -v "$PWD":/import untl-selfhost:local \
     /app/untl --upload-sqlite /import/state.sqlite3
   ```

3. Start the servers with `UNTL_DATABASE_URL` and `UNTL_CONNECTORS_KEY` set to the contents of
   the old `connectors.key`, so connections saved before still open.

A server that starts with an empty Postgres and finds a SQLite file at `UNTL_DB` uploads it too.

To go back to one server on SQLite: `untl --export-sqlite state.sqlite3` with the same
`UNTL_DATABASE_URL`, then run one server without `UNTL_DATABASE_URL` and with `UNTL_DB` on that
file.

### Sizing

Measured on one Apple M4 Pro (14 cores, 24 GB): release builds of the server, Postgres 17 in
Docker Desktop on the same Mac (8 vCPU), the load generator on the same Mac
(`scripts/loadtest-ha.mjs`, 60 apps, 20 seconds per phase, requests sent round-robin to the
servers with no sticky sessions). "Open an app" is what a browser loads for a shared app: the app,
then its rows (2 requests). "Call an action" runs a server function that changes a row. Per
second: opens or actions completed; p95: 95th percentile time for one open or action. No request
failed in these runs.

| Storage | Servers | Clients | Open an app: per second | p95 | Call an action: per second | p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SQLite (today) | 1 | 16 | 1,138 | 16 ms | 16 | 1,045 ms |
| Postgres | 1 | 16 | 544 | 33 ms | 15 | 1,115 ms |
| Postgres | 2 | 16 | 469 | 54 ms | 15 | 1,108 ms |
| SQLite (today) | 1 | 4 | 1,142 | 4 ms | 16 | 259 ms |
| Postgres | 1 | 4 | 512 | 9 ms | 15 | 284 ms |
| Postgres | 2 | 4 | 157 to 215 | 24 to 33 ms | 15 | 343 ms |

How to read it:

- **Postgres storage costs about half of one server's request rate**, because every change takes
  a round trip to Postgres while it holds the lock. Here that round trip goes through Docker
  Desktop's network; on a Linux network in one zone it is shorter.
- **A second server adds availability, not speed.** Under load the servers take turns (about
  85% of one server here). At light load with requests spread round-robin, the lock moves to
  the other server on almost every request; each move costs a few round trips plus reopening
  the local copy (about 1 ms), so the rate drops further. Sticky sessions (on by default in the
  chart and the compose file) keep each browser on one server and reduce the moves.
- **Actions are limited by the function sandbox, not by storage.** An action holds the write lock
  while its server function runs (about 65 ms here: a new function process for each call), so
  the whole cluster runs about 15 actions per second, the same as one SQLite server today.
  Adding servers does not change that.
- **Each server's disk and memory:** the local copy is as large as the database; while it loads
  again, plan twice that (`database.cacheSize`). A new server downloads the whole database at
  start, so the start time grows with the database size.

Size for the single-writer rate: pick the request rate a team needs from the rows above, and use
2 servers (3 across zones) so one can stop. Run your own numbers with the script against your
Postgres:

```sh
cargo test write_loadtest_app_file -- --ignored     # writes target/loadtest-app.txt
node scripts/loadtest-ha.mjs https://untl-a.internal https://untl-b.internal
```

### Limits

- One writer at a time across all servers (see above). This is a high-availability setup, not a
  way to scale writes out.
- Each request holds the write lock for its whole run, so a slow request (an action, a large
  import) delays the other servers too, as on one SQLite server.
- During a Postgres failover, requests fail until Postgres is back. A server reconnects by itself:
  a connection that drops before a request changed anything is retried once.
- The leader lease is checked every second. If a server loses its Postgres connection without
  noticing, its sweeps can run for about a second after another server took the lease. Every
  database change still goes through the lock and the fence, so stored data stays correct, but an
  outside effect of a sweep (a Slack alert, a CRM call) can happen twice in that window.
- Some limits count per server, in memory: connector calls at once per workspace owner (3 per
  server), the model circuit breaker, and the model call budget `UNTL_PLAN_LIMIT` (each server
  counts its own, so 2 servers allow twice as many calls). Build progress also lives in the server
  that runs the build, which is why sticky sessions are on.
- Only one Untl installation per Postgres schema. Two installations can share one Postgres
  database with different `UNTL_DATABASE_SCHEMA` values.

### Test it on Postgres

The normal test suite runs on SQLite. To run the whole suite on Postgres (each test gets its own
schema), plus the tests for two servers (writes seen on both, no lost update, one sweeper at a
time, takeover, reconnect, upload, export), point it at an empty test database:

```sh
docker run -d --name untl-pg-test -p 127.0.0.1:55499:5432 -e POSTGRES_USER=untl \
  -e POSTGRES_PASSWORD=untl -e POSTGRES_DB=untl postgres:17-alpine -c max_connections=500
UNTL_TEST_DATABASE_URL='postgres://untl:untl@127.0.0.1:55499/untl?sslmode=disable' cargo test
```

## Security model

What leaves your network:

- **Model calls only.** When someone builds or edits an app with AI, the server sends their request, the app's current source and a description of the data they attached to the model provider: Fireworks for Nexus Auto, or the provider of the key that person set. Nothing is sent when nobody uses AI.
- Nothing else by default: no telemetry, no license check-in, no update check. Features a person or admin connects on purpose (Google Sheets, GitHub, Slack, voice, a guest origin on AWS) call those services; none is on until someone connects it. To enforce this, set `server.egress.restrict` in Helm or an egress firewall that allows only your model provider.

What stays inside:

- Accounts, workspaces, apps, versions, results and generated code: SQLite at `/data/state.sqlite3` on your volume, or, with `UNTL_DATABASE_URL`, in your Postgres (each server keeps a copy in `/data`).
- The license and model key: mounted as a file and an environment variable of the server only, never passed to the sandbox and never stored in the database.

The build sandbox takes source files and returns one HTML page ([contract](sandbox.md)). The model's code is type-checked and bundled there, never run; it runs only in a viewer's browser frame. The sandbox:

- has no network egress: Compose puts it on an `internal` network, Helm adds a NetworkPolicy with no egress rule and ingress only from the server;
- gets no secrets and no service account token; its environment is only its own limits, and each build gets a fixed, minimal environment;
- runs as uid 10001 with a read-only root filesystem, all capabilities dropped and no privilege escalation;
- builds each request in a fresh folder under its tmpfs `/tmp` and deletes it afterwards; it reads only `src/` and the template's installed packages, and refuses other paths and CSS plugins;
- has limits: 2 CPUs, 2 GB memory, 512 processes and 55 seconds per build by default, one build at a time per container (more wait in a queue of 8, then get a busy reply).

Stronger isolation (optional): run the sandbox under gVisor. Compose: install `runsc` on the host and uncomment `runtime: runsc`. Kubernetes: create a RuntimeClass (GKE Sandbox provides `gvisor`) and set `sandbox.runtimeClassName`. Kata Containers or Firecracker through a RuntimeClass work the same way. Untl cloud runs the same build in a Firecracker microVM (Lambda).

Who can sign in: anyone who reaches the server can create an account and their own workspace. There is no email verification or password recovery yet. Keep Untl on your private network or VPN, or behind an authenticating proxy (for example oauth2-proxy, Cloudflare Access, IAP).

## Upgrade

Compose:

```sh
git pull
docker compose up -d --build     # or set UNTL_IMAGE to the new tag and run docker compose up -d
```

Helm:

```sh
helm upgrade untl deploy/helm/untl -n untl --reuse-values --set image.tag=NEW
```

The server creates and updates its SQLite tables on start. Back up first (below). To roll back, run the previous image with the backup taken before the upgrade.

With Postgres storage, `helm upgrade` replaces the pods one at a time while the others serve. The first new server upgrades the tables under the cluster lock. An upgrade that changes tables is not undone by starting the old image: restore the backup to roll back.

## Backup and restore

All state is one SQLite file. Take the copy with the server stopped so the file is consistent.

Compose:

```sh
docker compose stop untl
docker run --rm -v untl_untl-data:/data -v "$PWD":/backup busybox \
  sh -c 'cp /data/state.sqlite3 /backup/untl-$(date +%F).sqlite3'
docker compose start untl
```

Restore: stop `untl`, copy the backup to `/data/state.sqlite3` in the same volume (same command, reversed), start it.

Kubernetes: snapshot the PVC with your CSI VolumeSnapshot class, or scale to zero and copy the file:

```sh
kubectl -n untl scale deploy/untl --replicas=0
# mount the PVC in a temporary pod and copy /data/state.sqlite3 out, then
kubectl -n untl scale deploy/untl --replicas=1
```

`docker compose down` keeps the data volume; `docker compose down -v` deletes it.

With Postgres storage, back up Postgres: your provider's snapshots or point-in-time recovery, or `pg_dump -n untl` (one consistent snapshot, because each Untl request commits as one transaction). Also keep `UNTL_CONNECTORS_KEY`. For a plain SQLite copy at any time, with the servers running:

```sh
untl --export-sqlite /backup/untl-$(date +%F).sqlite3     # same UNTL_DATABASE_URL as the servers
```

Restore: into an empty schema, `pg_restore` the dump, or upload a SQLite copy with `untl --upload-sqlite FILE`. Then start the servers.

## Settings

| Variable | Where | Default in the image | Meaning |
| --- | --- | --- | --- |
| `UNTL_LICENSE_FILE` | server | `/run/secrets/untl-license` | Path to the license file |
| `UNTL_FIREWORKS_KEY` | server | unset | Nexus Auto key for the builder and planner |
| `UNTL_PLAN_LIMIT` | server | 20 (Compose and Helm set 200) | Model calls per server start |
| `UNTL_SANDBOX_URL` | server | unset (Compose and Helm set it) | Sandbox service base URL |
| `UNTL_DB` | server | `/data/state.sqlite3` | SQLite file. With `UNTL_DATABASE_URL`: each server's local copy is next to it, and a SQLite file there is uploaded once to an empty Postgres |
| `UNTL_DATABASE_URL` | server | unset | Postgres connection string: store state in Postgres so several servers can run ([High availability](#high-availability-several-servers-on-postgres)) |
| `UNTL_DATABASE_SCHEMA` | server | `untl` | Postgres schema for Untl's tables |
| `UNTL_DATABASE_CA_FILE` | server | unset | PEM file with the CA of a Postgres that uses a private CA |
| `UNTL_CONNECTORS_KEY` | server | unset | 64 hexadecimal characters that seal saved connection secrets (Postgres, HTTP APIs, Jira). Unset, the server makes `connectors.key` next to `UNTL_DB` on the data volume: back it up with the database, since saved connections cannot be opened without it |
| `UNTL_ADDR`, `UNTL_ALLOW_REMOTE` | server | `0.0.0.0:4317`, `1` | Listen address; `UNTL_ALLOW_REMOTE=1` allows a non-loopback address (the image sets it; a plain binary still refuses) |
| `UNTL_SANDBOX_CLI`, `UNTL_RUNTIME_CLI` | server | `/app/sandbox/cli.mjs`, `/app/runtime/fnrun.mjs` | Local build runner (used only without `UNTL_SANDBOX_URL`) and the app function runner |
| `UNTL_SANDBOX_CONCURRENCY` | sandbox | 1 | Builds at a time |
| `UNTL_SANDBOX_QUEUE` | sandbox | 8 | Builds waiting before a busy reply |
| `UNTL_SANDBOX_TIMEOUT_MS` | sandbox | 55000 | Deadline per build |

Other optional settings (Slack, GitHub, guest origin) are in [run-locally.md](run-locally.md) and [Hosted Studio](../operator/README.md).

## Limits today

- One writer at a time: with SQLite one server; with Postgres several servers for availability, but still one writer at a time (see [High availability](#high-availability-several-servers-on-postgres)). Size it for one team or department, not a whole large company on one instance.
- The AI app builder (projects, chat edits) uses the Nexus Auto key. Keys set in the UI drive the one-page generator. There is no setting yet for an arbitrary OpenAI-compatible endpoint (for example a model served inside your network).
- No published image: build it from source as above.
