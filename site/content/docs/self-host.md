# Self-host

Run Untl inside your own cloud or data centre: GCP, Azure, AWS, on-prem Kubernetes or one VM. Your workspaces, apps, results and generated code stay on your servers. The only traffic that leaves your network is the model call that builds or edits an app, to the model provider you choose.

## One image, two roles

Untl ships as one container image (linux/amd64 and linux/arm64), built from the `Dockerfile` in the repository. It has two roles:

| Role | What it runs | Network |
| --- | --- | --- |
| `server` | The Untl server (Rust), the web app, SQLite storage, guest links, app server functions (QuickJS, one process per call). | Your users reach it. It reaches the model provider. |
| `sandbox` | The app build sandbox: type check and bundle of generated code. | Only the server reaches it. It reaches nothing. |

The server picks the sandbox like this: `UNTL_SANDBOX_URL` set means the sandbox container (self-host). `UNTL_SANDBOX_FUNCTION` set means the AWS Lambda (Untl cloud). Neither means a local child process.

## The evaluation license

Untl does not start without a signed license. The license is checked offline, before the server opens its database or starts its listener. It sends no telemetry.

`licensing/evaluation.license` is a free evaluation license for judges, reviewers and anyone trying Untl. It is public on purpose and limited in time: it expires on 18 Jan 2027. Use it as it is. Do not edit or reformat the file: any change breaks the signature. It is for evaluation, not for production use.

Production use needs a license issued for your company. To ask for one, open a GitHub issue on wicolian/untl titled "License request". Do not put secrets or private details in the issue.

A license file has compact JSON on the first line and its Ed25519 signature in hexadecimal on the second. The signed fields are the product identifier, company, license ID, issue time and expiration time. The public key is `licensing/issuer.der`.

To run a licensed installation:

1. Copy the license file to a private directory outside the source checkout. Limit access to the service user. In a container, mount it read only.
2. Set `UNTL_LICENSE_FILE` to the absolute path of that file. Never commit a company license or put it in a public image.
3. Start the server with a correct UTC clock. A missing, unreadable, invalid, future-dated or expired license stops startup.
4. To renew, replace the file with a new signed license and restart. An invalid license does not delete stored results.

## Docker Compose

You need Docker 24 or newer with Compose v2.

```bash
git clone https://github.com/wicolian/untl && cd untl
cp deploy/docker/env.example .env
# Edit .env: UNTL_LICENSE_PATH=/absolute/path/to/your.license, and UNTL_FIREWORKS_KEY if you have one.
sudo chown 10001 /absolute/path/to/your.license && sudo chmod 0400 /absolute/path/to/your.license
docker compose up -d --build
```

To try it with the evaluation license, set `UNTL_LICENSE_PATH` to the absolute path of `licensing/evaluation.license`.

Open `http://localhost:4317` and create the first account. That account owns its workspace. The first `--build` compiles Untl from source, about 4 to 10 minutes on 4 cores. Later starts take seconds.

Check it:

```bash
docker compose ps                         # both services healthy
curl -s http://localhost:4317/api/health  # {"ok":true}
```

Compose listens on 127.0.0.1 only. Put your TLS reverse proxy (Caddy, nginx, a cloud load balancer) in front of it, or set `UNTL_BIND=0.0.0.0` on a private network. Untl accepts browser calls only from its own address, so serve it under one host name.

## Kubernetes with Helm

You need Kubernetes 1.27 or newer and Helm 3. Untl does not publish an image yet, so build it into your registry:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t registry.example.com/untl:0.1.0 --push .
```

Create the secrets and install:

```bash
kubectl create namespace untl
kubectl -n untl create secret generic untl-license --from-file=license=/path/to/your.license
kubectl -n untl create secret generic untl-model --from-literal=fireworks-key="$FIREWORKS_KEY"   # optional
helm install untl deploy/helm/untl -n untl \
  --set image.repository=registry.example.com/untl --set image.tag=0.1.0 \
  --set license.existingSecret=untl-license \
  --set modelKey.existingSecret=untl-model
```

Sign-up: the image sets `UNTL_SIGNUP=first`, so only the first account can sign up. Others need an email domain in `UNTL_SIGNUP_DOMAINS` (a comma list), or `UNTL_SIGNUP=open`. Every account can spend the server's model key, so on a public ingress also put an authenticating proxy in front.

The server runs as one replica with the `Recreate` strategy, because SQLite lives on one volume. The chart's NetworkPolicy gives the sandbox no egress and ingress only from the server. It needs a CNI that enforces NetworkPolicy. A sandbox `runtimeClassName` such as `gvisor` is recommended on top.

The main values are in `deploy/helm/untl/values.yaml`.

## Security model

What leaves your network:

- **Model calls only.** When someone builds or edits an app with AI, the server sends their request, the app's current source and a description of the attached data to the model provider: Fireworks for Nexus Auto, or the provider of the key that person set. Nothing is sent when nobody uses AI.
- Nothing else by default: no telemetry, no license check-in, no update check. Features a person connects on purpose (Google Sheets, GitHub, Slack, voice) call those services.

What stays inside:

- Accounts, workspaces, apps, versions, results and generated code, in SQLite at `/data/state.sqlite3` on your volume.
- The license and the model key. They go to the server only, never to the sandbox, and are never stored in the database.

The build sandbox type-checks and bundles the model's code. It never runs it. The code runs only in a viewer's browser frame. The sandbox has no network egress, gets no secrets, runs as uid 10001 with a read-only root filesystem and all capabilities dropped, and builds each request in a fresh folder.

Anyone who reaches the server can create an account and their own workspace. There is no email verification or password recovery yet. Keep Untl on your private network or VPN, or behind an authenticating proxy.

## Upgrade

```bash
git pull
docker compose up -d --build
```

With Helm:

```bash
helm upgrade untl deploy/helm/untl -n untl --reuse-values --set image.tag=NEW
```

The server creates and updates its SQLite tables on start. Back up first. To roll back, run the previous image with the backup taken before the upgrade.

## Back up and restore

All state is one SQLite file. Copy it with the server stopped, so the file is consistent.

```bash
docker compose stop untl
docker run --rm -v untl_untl-data:/data -v "$PWD":/backup busybox \
  sh -c 'cp /data/state.sqlite3 /backup/untl-$(date +%F).sqlite3'
docker compose start untl
```

To restore, stop `untl`, copy the backup to `/data/state.sqlite3` in the same volume, and start it. `docker compose down` keeps the data volume. `docker compose down -v` deletes it.

Back up the `connectors.key` file next to the database too, when you do not set `UNTL_CONNECTORS_KEY`. Without it, saved connections cannot be opened.

## Settings

| Variable | Where | Default in the image | Meaning |
| --- | --- | --- | --- |
| `UNTL_LICENSE_FILE` | server | `/run/secrets/untl-license` | Path to the license file. |
| `UNTL_FIREWORKS_KEY` | server | unset | Nexus Auto key for the builder and planner. |
| `UNTL_PLAN_LIMIT` | server | 20 (Compose and Helm set 200) | Model calls per server start. |
| `UNTL_SANDBOX_URL` | server | unset (Compose and Helm set it) | Sandbox service base URL. |
| `UNTL_DB` | server | `/data/state.sqlite3` | SQLite file. |
| `UNTL_CONNECTORS_KEY` | server | unset | 64 hexadecimal characters that seal saved connection secrets. Unset, the server makes `connectors.key` next to `UNTL_DB`. |
| `UNTL_ADDR`, `UNTL_ALLOW_REMOTE` | server | `0.0.0.0:4317`, `1` | Listen address. `UNTL_ALLOW_REMOTE=1` allows a non-loopback address. |
| `UNTL_SANDBOX_CONCURRENCY` | sandbox | 1 | Builds at a time. |
| `UNTL_SANDBOX_QUEUE` | sandbox | 8 | Builds waiting before a busy reply. |
| `UNTL_SANDBOX_TIMEOUT_MS` | sandbox | 55000 | Deadline per build. |

## Limits today

- One server process with SQLite. Size it for one team or department, not a whole large company on one instance.
- The AI app builder uses the Nexus Auto key. Keys set in the UI drive the one-page generator. There is no setting yet for an arbitrary OpenAI-compatible endpoint.
- No published image. Build it from source as above.
