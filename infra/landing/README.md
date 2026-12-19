# Landing page (untl.fyi)

This root adopts the hand-made landing bucket and CloudFront distribution with
import blocks. It has its own state, apart from the runtime stack in `../`.

```sh
umask 077
state_dir="$HOME/.local/share/untl/terraform-landing"
mkdir -p "$state_dir"
export TF_DATA_DIR="$state_dir/provider"
export TF_VAR_account=...          # keep outside the repository
export TF_VAR_certificate_arn=...  # the us-east-1 certificate the distribution uses today
terraform -chdir=infra/landing init -backend-config="path=$state_dir/landing.tfstate"
terraform -chdir=infra/landing plan
```

The first plan must say `7 to import, 0 to add, 0 to change, 0 to destroy`.
Any change in that plan means the code and the live resources differ: fix the
code, never apply a change on import. Upload the site with
`aws s3 sync <built landing folder> s3://untl-fyi-8800f53d400d --delete`, then invalidate
`/*` on the distribution.
