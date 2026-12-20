# untl-sandbox-v1: the build sandbox as a Lambda container image (arm64, Node LTS).
# The template and its node_modules are baked in, so a build never installs or downloads.
FROM public.ecr.aws/lambda/nodejs:24

WORKDIR ${LAMBDA_TASK_ROOT}
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY template/package.json template/package-lock.json template/
RUN cd template && npm ci --no-audit --no-fund --ignore-scripts=false && npm cache clean --force \
 && test -x node_modules/@typescript/typescript-linux-arm64/lib/tsc
# The Lambda context contains sandbox/ only. Bake the same vendor script
# here so checking a hosted scene never builds or downloads it per request.
COPY scripts/pin-hosted-vendor.mjs /tmp/preview/sandbox/scripts/
RUN ln -s "$PWD/template" /tmp/preview/sandbox/template \
 && node /tmp/preview/sandbox/scripts/pin-hosted-vendor.mjs \
 && mv /tmp/preview/runtime/vendor ./vendor
COPY template/ template/
COPY mount.mjs run.mjs pack.mjs lambda.mjs hosted-vendor.json ./
RUN node -e 'const {file}=require("./hosted-vendor.json").three;require("fs").accessSync("./vendor/"+file)'
# Fail the image build, not the first invocation, if the template does not build here.
RUN echo '{"files":{},"command":"build"}' | node -e 'import("./run.mjs").then(async m=>{const r=await m.runSandbox(JSON.parse(require("fs").readFileSync(0,"utf8")));if(!r.ok){console.error(r.log);process.exit(1)}console.log("template builds:",r.bytes,"bytes in",r.durationMs,"ms")})'

CMD ["lambda.handler"]
