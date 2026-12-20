# Untl on AWS

The private Linux operator or [hosted Studio](../operator/README.md) holds accounts, approved snapshots, generated source, Slack bindings and the results archive. Keep it behind an authenticated proxy. The hosted stack separates the workspace and guest APIs. Do not expose the operator to make Slack work. Bolt uses outbound Socket Mode.

## Isolated stack

For the Untl deployment, supply the existing public hosted zone ID in `TF_VAR_guest_zone_id`. This adds app, demo and run subdomains. No apex records change. Omit it on unrelated test accounts.

This Terraform root owns one stack per AWS account in us-east-1. It uses separate local state, a dedicated Lambda execution role, HTTP API, log group, and on-demand DynamoDB table. It references an existing account permission boundary named `KoushikBoxUsEast1`. In another account use its approved boundary in the role resource. No other project state is read. Never initialize against a shared state path or import another project's resources. The data and retirement tables are protected against accidental destruction.

Build the web bundle and archive from the same revision. Use a dedicated AWS profile in your shell. Before any deployment check the account number against your own records. Set `TF_VAR_account` to the intended account and keep it outside the repository. The provider checks this value. The emulation switch accepts only an HTTPS loopback endpoint. For an emulator use a separate state directory, provider data directory, emulator credentials and CA, and set `TF_VAR_emulator` to the emulator URL. Unset it for an authorized real deployment.

```sh
umask 077
(cd web && npm ci && npm run build)
(cd runtime && npm ci --ignore-scripts && npm test && npm run package)
cargo build --locked --target aarch64-unknown-linux-musl
python3 operator/package.py
export TF_VAR_operator_archive=/tmp/untl-cloud/operator.zip
export TF_VAR_archive=/tmp/untl-cloud/runtime.zip
state_dir="$HOME/.local/share/untl/terraform"
mkdir -p "$state_dir"
export TF_DATA_DIR="$state_dir/provider"
terraform -chdir=infra init -backend-config="path=$state_dir/runtime.tfstate"
terraform -chdir=infra validate
terraform -chdir=infra plan -out="$state_dir/runtime.tfplan"
```

Review the actions and role policy. A code-only update should change only the Untl Lambda. To deploy an approved plan and obtain the operator setting, run

```sh
terraform -chdir=infra apply "$state_dir/runtime.tfplan"
export UNTL_GUEST_ORIGIN="$(terraform -chdir=infra output -raw guest_origin)"
```

The operator needs permission to invoke only `untl-runtime-v1` in us-east-1. Start it with the matching AWS identity and guest origin. Keep deployment rights separate. With no guest origin, the web server supports local HTML apps only. Keep the operator and database running to collect closed results. See [Slack setup](../slack/README.md) for the optional bot.

### Other projects in the same account

The hosted operator creates and deletes API Gateway custom domains and ACM certificates for owners' own subdomains. It may delete only what carries its `untl:site` tag. Both variables below are required and may not be empty, so every plan names what the role must never touch. The role policy denies any change, tag, untag or delete on them, whatever tag they get.

| Variable | Type | Denied actions |
| --- | --- | --- |
| `protected_domain_names` | list of exact domain names | `apigateway:POST`, `PUT`, `PATCH`, `DELETE` on the domain, its paths (API mappings) and its tags path |
| `protected_certificate_arns` | list of us-east-1 certificate ARNs | `acm:AddTagsToCertificate`, `acm:DeleteCertificate`, `acm:RemoveTagsFromCertificate` |

Untl's own names (`untl.fyi` and its subdomains) and the guest certificates are always denied as well. If the account holds no other project, list Untl's own app domain and certificate. Keep the values in a tfvars file in the state directory, never in the repository, and pass it to every plan:

```sh
terraform -chdir=infra plan -var-file="$state_dir/protected.tfvars" -out="$state_dir/runtime.tfplan"
```

The file sets `protected_domain_names = ["<domain>", ...]` and `protected_certificate_arns = ["<certificate ARN>", ...]`.

**Residual risk.** A domain or certificate in this account that is not on these lists is protected by the operator code only, not by IAM:

- ACM authorizes the tags on `RequestCertificate` as `acm:AddTagsToCertificate`, and IAM cannot limit that action to new certificates. So the role could, in principle, tag another unlisted certificate `untl:site` and then delete it. ACM refuses to delete a certificate that a load balancer, CloudFront or API Gateway still uses, so the exposure is an unlisted certificate that nothing uses. The operator code never calls `AddTagsToCertificate` by itself, and only deletes the certificate ARN it stored for a host it set up.
- API Gateway: tagging an existing domain (`TagResource`) also needs `apigateway:PATCH`, which the role never has, so it cannot tag and then delete an unlisted domain. Creating a domain needs `POST` and `PUT` with the `untl:site` tag.

## Build sandbox

The [build sandbox](../docs/sandbox.md) is a separate Terraform root, `infra/sandbox`, with its own state file next to this stack's, so the main deploy and its plan check are untouched. It owns an ECR repository (`untl-sandbox-v1`, immutable tags, last 5 images kept, readable only by Lambda for this function), the Lambda function `untl-sandbox-v1` from that image (arm64, 3008 MB, 60 s, 10 reserved concurrent executions), its log group (7 days) and a role that can write those logs and nothing else. A resource policy lets only the hosted Studio role `untl-studio-v1` invoke it; that role's boundary already allows Lambda invoke, so this stack needs no change.

With Docker, Terraform and the account's profile in your shell, `sandbox/deploy.sh` builds the image from `sandbox/`, pushes it, shows the plan and asks before applying. A code change should show only `aws_lambda_function.sandbox[0]` updated in place. The first run creates the repository before the function. Test against the AWS Emulator with `TF_VAR_emulator` as for the main stack; the emulator takes the ECR and Lambda resources but does not run image functions, so run the image itself with Docker (see [docs/sandbox.md](../docs/sandbox.md#how-to-call-it)).

## Screenshot renderer

The hosted builder's visual review renders the built app at 1440x900 and 390x844 and looks at the screenshots. The operator zip has no room for a browser, so the render runs in its own Lambda container image, `untl-vision-v1` (arm64, Node 22, 2048 MB, 45 s). Like the build sandbox it has its own Terraform root, `infra/vision`, and its own state file, so the main deploy and its plan check are untouched. The image carries headless Chromium 158 (the `@sparticuz/chromium` arm64 pack) and Playwright Core; Chromium and its Amazon Linux 2023 libraries are unpacked at image build time. See [vision/README.md](../vision/README.md) for the request and reply contract.

With Docker, Terraform and the account's profile in your shell, `vision/deploy.sh` builds the image from `vision/`, pushes it to the `untl-vision-v1` repository, shows the plan and asks before applying. The first run creates the repository before the function. The Studio role's policy in `infra/operator.tf` grants `lambda:InvokeFunction` on that one function, and the Studio environment sets `UNTL_VISION_FUNCTION=untl-vision-v1`. Without that variable (self-hosted, local, tests) the builder uses the local `agent-browser` CLI as before. The renderer is fail-open: a render error or timeout only skips the screenshot review and never fails a build.

## Operations

- Every action creates a new bounded QuickJS instance inside a worker in a shared Lambda function. It is suitable for short JSON transformations. There is no long-lived application VM, package manager or outbound service access in guest code.
- The owner endpoint invokes Lambda using IAM. The HTTP integration handles guest requests only. Give out the full app link only to intended viewers. Anyone holding it can use the app. Never log links or request bodies.
- The API checks every deadline independently. The private operator sweeps every two seconds and attempts cloud retirement every ten seconds, retrying failures after a minute. Hosted Studio uses a separate queue and an EventBridge rule every minute. See [idle closeout](../operator/README.md#idle-closeout). Retirement removes the deployed source, selected snapshot and active grant from the app record. Owner results and code remain in the private database. A disconnected operator can delay retirement. Restore it within the 30-day cloud recovery window after the deadline.
- Cost depends on requests, runtime, storage and logs. The runtime Lambda allows 100 reserved concurrent executions and the studio Lambda allows 20, with gateway throttles and per-grant action limits. They do not cap the bill. The gateway rate limit of 50 requests per second (burst 200) is what limits cost. Unused deployments do not run a worker. See [runtime limits](../runtime/README.md).
- For rollback, rebuild a known good archive and review a fresh plan. Keep the same origin and state. Stop issuing new links and close any outstanding apps before taking the operator offline. Revoking a link cannot erase a visitor's copy.
