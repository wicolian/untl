# Put an assigned app on a custom domain

Use an unused, dedicated HTTPS subdomain such as `review.example.com`. Untl serves a full-page participant view at its root. The hostname carries no access grant. Reviewers still sign in with their assigned account and confirm the site. Their data stays inside the Untl frame. This flow shares one app per hostname and supports one hostname per app.

## Workspace owner

1. In hosted Studio choose **Launch → Assigned people**. Assign the approved records, then choose **Custom domain** and enter the subdomain. Confirm the host and every participant view in the rehearsal.
2. Send the DNS administrator the TXT name and value in the owner panel. These are public routing details. Do not publish account identifiers, links or session details. Keep exactly one `untl-site-v1=` value at that name.
3. Have the operator configure HTTPS as described below. Wait for DNS to propagate, then choose **Verify ownership**. This checks the TXT record. Choose **Open site** to check the certificate and routing separately.
4. Verify a participant can open their own assignment. For an existing portal that already serves other pages, use the [embed snippet](../../sdk/README.md#embed-an-assigned-miniapp-in-your-product) instead.

## Operator

Use this independent Terraform root once per hostname. Use the same account and region as the Untl HTTP API. Keep state outside the checkout and separate from the main infrastructure. Check ownership and permission for the requested address. Leave existing hostnames in place. Never replace an unrelated certificate, site or record.

| Input | Purpose |
| --- | --- |
| `account` | AWS account with the Untl HTTP API |
| `api_id` | ID of the existing Untl HTTP API with its default stage |
| `host` | Dedicated lowercase subdomain without a scheme, port, path or wildcard |
| `zone_id` | Optional authorized public Route 53 zone for managed DNS |
| `proof` | Optional public TXT value shown by Studio for managed DNS |
| `certificate_arn` | For external DNS, use an issued certificate covering this exact hostname in us-east-1 |

For managed DNS, the stack requests and validates an ACM certificate, maps the HTTPS endpoint and creates an alias. Keep the validation CNAME for renewal. Supply the TXT value as `proof` only if this stack owns the record. For external DNS, issue and validate the certificate first. Set the subdomain CNAME to the Terraform output `cname`. The DNS administrator adds the TXT record separately. The application itself cannot edit DNS or issue certificates.

Provide inputs using Terraform variables outside the repository. Use a different working directory for state and provider data per site. Review the saved plan before applying.

```sh
umask 077
site_dir="$HOME/.local/share/untl/sites/$TF_VAR_host"
mkdir -p "$site_dir"
export TF_DATA_DIR="$site_dir/provider"
terraform -chdir=infra/site init -backend-config="path=$site_dir/site.tfstate"
terraform -chdir=infra/site validate
terraform -chdir=infra/site plan -out="$site_dir/site.plan"
terraform -chdir=infra/site apply "$site_dir/site.plan"
```

## Transfer or rollback

Choose **Disconnect** first. This rotates the challenge and invalidates existing site sessions. It leaves ordinary assigned links available. Removing DNS alone can take time because resolvers cache answers. Remove the old TXT value. For managed DNS, remove the proof input and review a new plan for the single TXT removal. To transfer a hostname, keep the TLS mapping, launch a newly reviewed app for the same host and verify its fresh TXT value. To retire a hostname, remove external records and review removal of only that site's resources using its own state. Do not remove a shared validation record. Closing or expiring an app stops site access independently of DNS.

The app checks the exact host and current TXT answer on site entry, session creation and embedded requests. DNS unavailability can interrupt a session. A successful rehearsal covers the assigned data and action, while TLS and DNS require a live site check after setup.

# Put a link app on the owner's own subdomain, with sign-in

This second shape uses the same TXT record (`_untl.<host>` = `untl-site-v1=<app>.<nonce>`) and the same certificate and routing parts as above, but the operator Lambda creates them, so no Terraform root per host is needed.

## Workspace owner

1. Open a running link app, choose **Share → Domain and sign-in**, enter the subdomain and choose who can sign in: anyone with an email, listed emails, or one email domain. A workspace can connect 3 addresses, one per app.
2. Add the records the panel shows at your DNS provider: the TXT record, the certificate CNAME, and after the certificate is issued the CNAME that sends visitors to Untl. Choose **Check status** until it says **Live**.
3. People on the address sign in with a 6-digit code sent to their email. The Untl link keeps working without sign-in. **Remove address** stops the host at once and signs everyone out of it.

## Operator, once

- Set `site_from` (for example `no-reply@untl.fyi`) and `site_email_identity` (the verified SES identity, for example `untl.fyi`). Verify that identity in SES in us-east-1 and request SES production access. Without `site_from`, sign-in answers that email is not set up. In the SES sandbox, codes reach verified addresses only.
- The studio role gets `acm:RequestCertificate` (no resource-level permission exists), `acm:DescribeCertificate` and `acm:DeleteCertificate` on certificates in this account, and `apigateway:GET|POST|DELETE` on `/domainnames` paths, with an explicit deny on `untl.fyi` names. The runtime role gets `ses:SendEmail` on the one identity.
- Own server (self-hosted): the address is served by the Rust server behind your own proxy, with no AWS call. Codes are printed to the server console only when `UNTL_SITE_PRINT=1`, for local testing; there is no mail sender on an own server yet.
- Own server: an app can never take the address the Studio was opened on. If the Studio answers on more than one name, list them all in `UNTL_STUDIO_HOSTS` (comma separated), so no app can take any of them.
