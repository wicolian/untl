# Self-host Untl

Run Untl inside your own cloud or data centre: GCP, Azure, AWS, on-prem Kubernetes or one VM. Your workspaces, apps, results and generated code stay on your servers. The only traffic that leaves your network is the model call that builds or edits an app, to the model provider you choose.

Untl ships as one container image (linux/amd64 and linux/arm64) with two roles:

| Role | What it runs | Network |
| --- | --- | --- |
| `server` | The Untl server (Rust), the web app, SQLite storage, guest links, app server functions (QuickJS, one process per call) | Your users reach it; it reaches the model provider |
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
| `persistence.size`, `persistence.storageClass` | `5Gi`, cluster default | SQLite volume (ReadWriteOnce). Kept on `helm uninstall` |
| `ingress.*` | off | Host, class, TLS secret, annotations |
| `server.resources`, `sandbox.resources` | see file | Requests and limits |
| `sandbox.replicas`, `sandbox.concurrency` | `1`, `1` | Build capacity: replicas x concurrency builds at once |
| `sandbox.runtimeClassName` | empty | For example `gvisor` (see below) |
| `networkPolicy.enabled` | `true` | Sandbox: no egress, ingress only from the server |
| `server.egress.restrict`, `server.egress.httpsCidrs` | `false` | Limit the server to DNS, the sandbox and HTTPS to these ranges |

The server runs as one replica with the `Recreate` strategy because SQLite lives on one volume. NetworkPolicy needs a CNI that enforces it (Calico, Cilium, GKE Dataplane V2, AKS with Azure or Calico policy, kind 0.24+). Without one (for example EKS VPC CNI without the network policy agent) the sandbox can reach the network. `helm install` prints a one-line check; run it. On top of that, a sandbox `runtimeClassName` such as `gvisor` is recommended.

Without an ingress: `kubectl -n untl port-forward svc/untl 4317:80` and open http://localhost:4317.

## Security model

What leaves your network:

- **Model calls only.** When someone builds or edits an app with AI, the server sends their request, the app's current source and a description of the data they attached to the model provider: Fireworks for Nexus Auto, or the provider of the key that person set. Nothing is sent when nobody uses AI.
- Nothing else by default: no telemetry, no license check-in, no update check. Features a person or admin connects on purpose (Google Sheets, GitHub, Slack, voice, a guest origin on AWS) call those services; none is on until someone connects it. To enforce this, set `server.egress.restrict` in Helm or an egress firewall that allows only your model provider.

What stays inside:

- Accounts, workspaces, apps, versions, results and generated code: SQLite at `/data/state.sqlite3` on your volume.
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

## Settings

| Variable | Where | Default in the image | Meaning |
| --- | --- | --- | --- |
| `UNTL_LICENSE_FILE` | server | `/run/secrets/untl-license` | Path to the license file |
| `UNTL_FIREWORKS_KEY` | server | unset | Nexus Auto key for the builder and planner |
| `UNTL_PLAN_LIMIT` | server | 20 (Compose and Helm set 200) | Model calls per server start |
| `UNTL_SANDBOX_URL` | server | unset (Compose and Helm set it) | Sandbox service base URL |
| `UNTL_DB` | server | `/data/state.sqlite3` | SQLite file |
| `UNTL_CONNECTORS_KEY` | server | unset | 64 hexadecimal characters that seal saved connection secrets (Postgres, HTTP APIs, Jira). Unset, the server makes `connectors.key` next to `UNTL_DB` on the data volume: back it up with the database, since saved connections cannot be opened without it |
| `UNTL_ADDR`, `UNTL_ALLOW_REMOTE` | server | `0.0.0.0:4317`, `1` | Listen address; `UNTL_ALLOW_REMOTE=1` allows a non-loopback address (the image sets it; a plain binary still refuses) |
| `UNTL_SANDBOX_CLI`, `UNTL_RUNTIME_CLI` | server | `/app/sandbox/cli.mjs`, `/app/runtime/fnrun.mjs` | Local build runner (used only without `UNTL_SANDBOX_URL`) and the app function runner |
| `UNTL_SANDBOX_CONCURRENCY` | sandbox | 1 | Builds at a time |
| `UNTL_SANDBOX_QUEUE` | sandbox | 8 | Builds waiting before a busy reply |
| `UNTL_SANDBOX_TIMEOUT_MS` | sandbox | 55000 | Deadline per build |

Other optional settings (Slack, GitHub, guest origin) are in [run-locally.md](run-locally.md) and [Hosted Studio](../operator/README.md).

## Limits today

- One server process with SQLite: size it for one team or department, not a whole large company on one instance.
- The AI app builder (projects, chat edits) uses the Nexus Auto key. Keys set in the UI drive the one-page generator. There is no setting yet for an arbitrary OpenAI-compatible endpoint (for example a model served inside your network).
- No published image: build it from source as above.
