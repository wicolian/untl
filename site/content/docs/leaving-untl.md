# Leaving Untl

<!--
Facts in this page come from the repository:
- src/builder/project_files.rs: zip export (/api/projects/{id}/files/{n}/zip), zip import
  (/api/projects/{id}/files/import), manifest export, the files in the zip and its README.
- sandbox/template/package.json and vite.config.ts: npm ci, npm run build, dist/index.html.
- src/manifest.rs and src/import.rs: untl.json export and import (/api/apps/{id}/manifest, /api/import).
- docs/manifest.md, docs/import.md, docs/sandbox.md.
- docs/self-host.md, compose.yaml, deploy/docker/compose.ha.yaml, deploy/helm/untl: image,
  Compose, Helm, Postgres with UNTL_DATABASE_URL and UNTL_CONNECTORS_KEY.
- licensing/README.md: source-available distribution, signed licence required at startup.
- docs/concepts.md: apps read through the Business map and never copy it.
-->

Untl is built so you can leave. This page lists what you can take, how to run it without the hosted service, and what you lose when we are gone. Every step is in the public repository.

## Export an app

Every app is files in its Code tab.

1. Open the app in Studio and open the **Code** tab.
2. Pick the version you want.
3. Choose **Download zip**.

The zip is a Vite and React project that builds on its own. It holds:

- `package.json`, `package-lock.json`, `index.html`, `tsconfig.json`, `vite.config.ts` and `components.json`.
- `src/`: `App.tsx`, your components, `src/untl.json` (title, theme, tables and actions) and the template files.
- `untl.json` at the root: the app manifest. It names the app, the map objects and fields it reads, its actions, who signs in, the row rule and the end condition.
- `README.md`: how to build the project and how to bring it back.

Older one-page apps have no project files. Their Code tab offers **Download file** (one `.untl.html` page) and **Download git repository** (a git bundle of the version history).

You can also fetch the pieces directly:

```sh
# The whole project as a zip.
curl -OJ https://your-untl.example/api/projects/<project>/files/<n>/zip

# Only the app manifest.
curl -s https://your-untl.example/api/apps/<app>/manifest
```

## Run the exported project on its own

You need Node 22.12 or newer and npm.

```sh
unzip my-app-v1.zip
cd my-app
npm ci
npm run build
```

`npm run build` runs the type check and Vite, and writes `dist/index.html` as one self-contained page. Serve `dist/` from any static host.

Outside Untl, `window.untl` is not set. The page has no sign-in, no rows from the Business map, no server actions and no Untl data. It is the interface only. In your own copy you can change any file, including `src/lib/untl.ts`, to point the app at a backend of your choice.

## Bring an app back

The manifest goes both ways. To move an app into any Untl workspace, hosted or self-hosted:

- In the Code tab, choose **Import zip** and pick an exported zip. Untl rebuilds the page and saves it as a new version.
- Or send the manifest to `POST /api/import` with `{"manifest": {...}, "confirm": true}`. The **Import** page in Studio walks through the same two steps, review then confirm. The manifest carries the data bindings, actions, sign-in rule, row rule and end condition. Map access starts at none until an owner grants it.

```sh
curl -sS -H 'content-type: application/json' \
  -d '{"manifest": '"$(cat untl.json)"', "confirm": true}' \
  https://your-untl.example/api/import
```

## Move a workspace to self-host

Untl ships as one container image with two roles: `server` (the Rust server, the web app and storage) and `sandbox` (the build sandbox, no network). You can run it on one VM, with Docker Compose, or on Kubernetes with Helm.

You need a signed licence file. The repository includes a free evaluation licence in `licensing/evaluation.license` that works until 18 Jan 2027. Production use needs a commercial licence issued for your company; open a GitHub issue on `wicolian/untl` titled "License request".

### One server with SQLite

```sh
git clone https://github.com/wicolian/untl && cd untl
cp deploy/docker/env.example .env
# Edit .env: UNTL_LICENSE_PATH=/absolute/path/to/your.license
# and UNTL_FIREWORKS_KEY if you have one.
sudo chown 10001 /absolute/path/to/your.license && sudo chmod 0400 /absolute/path/to/your.license
docker compose up -d --build
```

Open `http://localhost:4317` and create the first account. It owns the workspace. All state is one SQLite file at `/data/state.sqlite3` on the data volume. Back it up with the server stopped, and back up `connectors.key` next to it, because saved connections cannot be opened without that key.

The image sets `UNTL_SIGNUP=first`, so only the first account can sign up. Others need an email domain in `UNTL_SIGNUP_DOMAINS`, or `UNTL_SIGNUP=open`. Keep it behind a private network or an authenticating proxy.

### Kubernetes with Helm

```sh
docker buildx build --platform linux/amd64,linux/arm64 -t registry.example.com/untl:0.1.0 --push .

kubectl create namespace untl
kubectl -n untl create secret generic untl-license --from-file=license=/path/to/your.license
helm install untl deploy/helm/untl -n untl \
  --set image.repository=registry.example.com/untl --set image.tag=0.1.0 \
  --set license.existingSecret=untl-license
```

With SQLite the chart runs one server replica on one volume. There is no published image yet, so build it from source into your registry.

### Several servers on Postgres

Set `UNTL_DATABASE_URL` to Postgres 14 or newer (tested with 17) and several servers can run behind one load balancer. When one server stops, the others keep serving. Every server also needs the same `UNTL_CONNECTORS_KEY` (64 hexadecimal characters, for example `openssl rand -hex 32`), because a key file on one disk would not open secrets saved by another server.

Docker Compose:

```sh
cp deploy/docker/env.example .env
# set UNTL_LICENSE_PATH, UNTL_PG_PASSWORD and UNTL_CONNECTORS_KEY
docker compose -f deploy/docker/compose.ha.yaml --env-file .env up -d --build
```

Helm:

```sh
kubectl -n untl create secret generic untl-database \
  --from-literal=url='postgres://untl:PASSWORD@pg.example.internal:5432/untl?sslmode=require'
helm upgrade --install untl deploy/helm/untl -n untl --reuse-values \
  --set database.existingSecret=untl-database --set server.replicas=2
```

To move an existing SQLite install to Postgres:

1. Stop the server and copy `/data/state.sqlite3` and `connectors.key` out of its volume.
2. Upload the file into the empty Postgres once. It refuses if the schema already holds data and does not change the file:

   ```sh
   docker run --rm -e UNTL_LICENSE_FILE=/run/license -v /path/to/your.license:/run/license:ro \
     -e UNTL_DATABASE_URL='postgres://...' -v "$PWD":/import untl-selfhost:local \
     /app/untl --upload-sqlite /import/state.sqlite3
   ```

3. Start the servers with `UNTL_DATABASE_URL` and `UNTL_CONNECTORS_KEY` set to the contents of `connectors.key`.

To go back to one server on SQLite, run `untl --export-sqlite state.sqlite3` with `UNTL_DATABASE_URL` set, then start one server without `UNTL_DATABASE_URL` on that file.

Postgres stores SQLite pages, not Untl tables, so you cannot query app data with SQL in Postgres. Use `untl --export-sqlite FILE` for a copy. There is one writer at a time across all servers: Postgres adds availability, not write throughput. The full guide is in the repository at [docs/self-host.md](https://github.com/wicolian/untl/blob/main/docs/self-host.md).

### Move your workspace across

There is no one-click export of a whole hosted workspace today. To move, export each app's zip and `untl.json`, start your self-hosted server, import each manifest, and reconnect your sources on the Business map. Accounts, map lists and records start fresh on the new server unless you migrate the database yourself.

## Keep your data

Your data stays yours in both modes.

- The Business map is built from sources you connect: Postgres, Google Sheets, CSV, HTTP APIs, Jira, GitHub, Snowflake, Slack channels and others. Connected lists keep an approved snapshot plus a reference to the source, which remains yours.
- Apps read and write through the map and never hold the only copy. Deleting an app leaves its data on the map for the next app.
- On a self-hosted install, accounts, workspaces, apps, versions, results and generated code stay in your SQLite file or your Postgres database, on your servers. The only traffic that leaves your network is the model call that builds or edits an app, to the provider you choose. There is no telemetry, no licence check-in and no update check.

## What you lose without the hosted service

Be clear about the trade.

- **Running it is yours.** Hosted Untl handles servers, upgrades, backups, TLS and the build sandbox. Self-hosted, you run the server, the sandbox, a reverse proxy and TLS. The chart needs a CNI that enforces NetworkPolicy, and a sandbox runtime such as gVisor is recommended on top.
- **You supply a licence.** Untl does not start without a signed licence file, checked offline at startup. The evaluation licence expires on 18 Jan 2027. Production use needs a commercial licence.
- **You supply a model key for the AI builder.** Without `UNTL_FIREWORKS_KEY`, templates, saved skills, custom HTML and per-person model keys still work, but Nexus Auto does not. There is no setting yet for an arbitrary OpenAI-compatible endpoint.
- **Scale.** One writer at a time. Size a self-hosted install for one team or department, not a whole large company on one instance. There is no published image, so you build it from source.
- **Sign-up and identity.** Self-hosted sign-up has no email verification or password recovery. Keep it on a private network or behind an authenticating proxy. The hosted demo and its 24-hour workspaces are not part of self-host.
- **Support.** No hosted status page, SLA or managed incident response. The code is public and the issues are on GitHub.
