# Screenshot renderer (`untl-vision-v1`)

The hosted builder's visual review (`src/builder/vision.rs`) renders the built
app at 1440x900 and 390x844, measures it and asks Nexus Auto to look at the
screenshots. The operator Lambda is a zip with a 250 MB unzipped limit and no
browser, so the render runs in its own Lambda container image, `untl-vision-v1`
(arm64, Node 22, 2048 MB, 45 s).

The image carries headless Chromium 158 (the `@sparticuz/chromium` arm64 pack)
and Playwright Core. Chromium and its Amazon Linux 2023 libraries are unpacked
into `/opt/chromium` at image build time, so a cold start launches the browser
directly and writes nothing large to `/tmp`. Warm renders take about 2.6 s for
both viewports, including the 1.8 s settle wait.

## Contract

The Rust side invokes the function synchronously with one JSON payload:

```json
{
  "html": "<!doctype html>...",
  "viewports": [{"width": 1440, "height": 900, "label": "desktop", "settleMs": 1000}],
  "metricsScript": "(() => { ... })()",
  "pixelsScript": "(async () => { ... })()"
}
```

`html` is the preview already wrapped with the locked CSP by `vision.rs`; the
metrics and pixel scripts come from the same file, so the Lambda and the local
`agent-browser` path measure with identical code. The reply is
`{"shots": [{"label", "width", "jpeg", "metrics", "pixels", "thumb"}]}`, with
`jpeg` as base64, or `{"error": "..."}`. Any failure leaves the build unchanged:
the visual review is fail-open.

## Deploy

Same shape as the build sandbox (`sandbox/deploy.sh`): build the arm64 image,
push it to ECR, and apply `infra/vision` with its own state file. It needs
Docker, Terraform and the Untl AWS profile in the environment.

```sh
AWS_PROFILE=... vision/deploy.sh
```

The first run creates the ECR repository; the second creates the function. The
hosted Studio role (`untl-studio-v1`) invokes it through the resource policy
here and `UNTL_VISION_FUNCTION=untl-vision-v1` in `infra/operator.tf`. Without
that variable (self-hosted, local, tests) `vision.rs` uses `agent-browser` as
before.

## Local check

Run the image with Docker and invoke it through the Lambda runtime emulator:

```sh
docker build --platform linux/arm64 -t untl-vision-v1 vision
docker run -d --name vision -p 127.0.0.1:9000:8080 --memory 2048m untl-vision-v1
curl -s -X POST http://127.0.0.1:9000/2015-03-31/functions/function/invocations \
  -H 'content-type: application/json' --data-binary @request.json
docker rm -f vision
```

The Rust side can be pointed at that container with
`AWS_ENDPOINT_URL_LAMBDA=http://127.0.0.1:9000`, `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` set to any value and `UNTL_VISION_FUNCTION=untl-vision-v1`.
