#!/usr/bin/env bash
# Build the screenshot renderer image, push it to ECR and point untl-vision-v1 at it.
# Needs Docker, Terraform and an AWS profile for the Untl account in the environment
# (for example AWS_PROFILE=...). State lives next to the main stack's, in its own file.
# The first run makes the repository first, then the function.
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_REGION=us-east-1 AWS_PAGER="" TF_IN_AUTOMATION=1
state_dir="${UNTL_TF_STATE_DIR:-$HOME/.local/share/untl/terraform}"
export TF_DATA_DIR="$state_dir/vision-provider" TF_VAR_account="$(aws sts get-caller-identity --query Account --output text)"
tf() { terraform -chdir=infra/vision "$@"; }
tf init -input=false -no-color -backend-config="path=$state_dir/vision.tfstate" >/dev/null
if ! repo=$(tf output -raw repository_url 2>/dev/null) || [ -z "$repo" ]; then
  tf apply -input=false -no-color -auto-approve -target=aws_ecr_repository.vision >/dev/null
  repo=$(tf output -raw repository_url)
fi
tag="$(git rev-parse --short HEAD)-$(date +%s)"
export DOCKER_CONFIG="${DOCKER_CONFIG:-$(mktemp -d)}"
aws ecr get-login-password | docker login -u AWS --password-stdin "${repo%%/*}" >/dev/null
# One single-platform manifest: Lambda refuses image indexes with attestations.
BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker build -q --platform linux/arm64 -t "$repo:$tag" vision >/dev/null
docker push -q "$repo:$tag" >/dev/null
digest=$(aws ecr describe-images --repository-name untl-vision-v1 --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
export TF_VAR_image_digest="$digest"
tf plan -input=false -no-color -out="$state_dir/vision.tfplan" | grep -E '^  #|^Plan:|No changes' || true
read -r -p "Apply this plan? Type yes: " answer
[ "$answer" = yes ] || { echo "Not applied."; exit 1; }
tf apply -input=false -no-color "$state_dir/vision.tfplan" | grep -E 'Apply complete'
echo "untl-vision-v1 now runs $tag ($digest)"
