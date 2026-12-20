# syntax=docker/dockerfile:1.7
# Untl self-host image: the Rust server with the web app, SQLite storage, the app runtime
# (QuickJS for app server functions) and the build sandbox runner, in one image for
# linux/amd64 and linux/arm64. See docs/self-host.md.
#
#   docker build -t untl:local .
#   docker buildx build --platform linux/amd64,linux/arm64 -t untl:local .
#
# Roles: `server` (default) runs Untl on :4317, `sandbox` runs the build sandbox on :8080.
# No license, model key or database is baked in.

ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ARG RUST_IMAGE=rust:1-bookworm@sha256:348bbd81d9ca743b08e1093f830fb4c0460cedbf34e99689bb8f68872a33efd8

FROM ${NODE_IMAGE} AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# The web app reads these from outside web/ at build time (web/public/fonts links to docs/fonts).
COPY docs/fonts/ /src/docs/fonts/
COPY slack/manifest.json /src/slack/manifest.json
COPY sandbox/hosted-vendor.json /src/sandbox/
COPY runtime/stock-action.js /src/runtime/stock-action.js
RUN npm run build

FROM ${NODE_IMAGE} AS template
WORKDIR /src/sandbox
COPY sandbox/package.json sandbox/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
WORKDIR /src/sandbox/template
COPY sandbox/template/package.json sandbox/template/package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY sandbox/template/ ./

FROM ${NODE_IMAGE} AS runtime
WORKDIR /src/runtime
COPY runtime/package.json runtime/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY runtime/*.js runtime/*.mjs ./

FROM ${RUST_IMAGE} AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock build.rs ./
COPY src/ src/
COPY licensing/issuer.der licensing/
COPY web/src/starters/ web/src/starters/
COPY sandbox/template/src/ sandbox/template/src/
COPY sandbox/template/catalog.json sandbox/template/
COPY sandbox/template/package.json sandbox/template/package-lock.json sandbox/template/index.html sandbox/template/tsconfig.json sandbox/template/vite.config.ts sandbox/template/components.json sandbox/template/
COPY templates/ops-console.html templates/
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/target,sharing=locked \
    CARGO_BUILD_JOBS=4 cargo build --release --locked \
 && install -D -m 0755 target/release/untl /out/untl

FROM ${NODE_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 untl \
 && useradd --system --uid 10001 --gid untl --home-dir /data --shell /usr/sbin/nologin untl \
 && mkdir -p /data && chown untl:untl /data
WORKDIR /app
COPY --from=server /out/untl /app/untl
COPY --from=web /src/web/dist /app/web/dist
COPY --from=template /src/sandbox/template /app/sandbox/template
COPY --from=runtime /src/runtime /app/runtime
COPY runtime/vendor/ /app/runtime/vendor/
COPY --from=template /src/sandbox/node_modules /app/sandbox/node_modules
COPY sandbox/mount.mjs sandbox/run.mjs sandbox/pack.mjs sandbox/cli.mjs sandbox/server.mjs sandbox/hosted-vendor.json /app/sandbox/
COPY deploy/docker/entrypoint.sh /app/entrypoint.sh
# Fail the image build, not the first app build, if the template does not build here.
RUN echo '{"files":{},"command":"build"}' | node /app/sandbox/cli.mjs | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));if(!r.ok){console.error(r.log);process.exit(1)}console.log("template builds:",r.bytes,"bytes")'
# And that an app server function runs in QuickJS here.
RUN echo '{"code":"function (input) { return { sum: input.a + input.b }; }","input":{"a":2,"b":3}}' | node /app/runtime/fnrun.mjs | tee /dev/stderr | grep -q '"sum":5'
ENV UNTL_ADDR=0.0.0.0:4317 \
    UNTL_ALLOW_REMOTE=1 \
    UNTL_SIGNUP=first \
    UNTL_SHARED_OBJECTS=on \
    UNTL_DB=/data/state.sqlite3 \
    UNTL_SANDBOX_CLI=/app/sandbox/cli.mjs \
    UNTL_RUNTIME_CLI=/app/runtime/fnrun.mjs \
    UNTL_LICENSE_FILE=/run/secrets/untl-license \
    NODE_ENV=production
USER 10001:10001
VOLUME ["/data"]
EXPOSE 4317 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s \
  CMD ["node", "-e", "const ok=r=>r.ok?0:1;fetch('http://127.0.0.1:4317/api/health').then(ok,()=>fetch('http://127.0.0.1:8080/health').then(ok,()=>1)).then(c=>process.exit(c))"]
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
CMD ["server"]
