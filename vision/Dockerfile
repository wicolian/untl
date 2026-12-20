# untl-vision-v1: the hosted builder's screenshot renderer (arm64, Node 22).
# Chromium and the AL2023 libraries it needs are extracted at build time, so a
# cold start launches the browser without unpacking anything into /tmp.
FROM public.ecr.aws/lambda/nodejs:22

WORKDIR ${LAMBDA_TASK_ROOT}
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

ADD https://github.com/Sparticuz/chromium/releases/download/v158.0.1/chromium-v158.0.1-pack.arm64.tar /tmp/chromium-pack.tar
COPY extract-chromium.mjs /tmp/
RUN echo "30000a9cf258b2d933cb2a319325d8625281be2bbf97b239445e5119310a5956  /tmp/chromium-pack.tar" | sha256sum -c - \
 && mkdir -p /tmp/chromium-pack \
 && node --input-type=commonjs -e 'require("node:child_process").execFileSync(process.execPath,["/tmp/extract-chromium.mjs","/tmp/chromium-pack.tar","/opt/chromium"])' \
 && rm -rf /tmp/chromium-pack /tmp/chromium-pack.tar /tmp/extract-chromium.mjs \
 && test -x /opt/chromium/chromium

COPY render.mjs lambda.mjs ./
CMD ["lambda.handler"]
