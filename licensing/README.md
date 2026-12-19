# Untl self-host licensing

The Untl operator requires a signed license at startup. It checks the license before opening its database or starting its listener. Verification is offline and sends no telemetry. The hosted service manages its own license.

Judges and reviewers need no license: the hosted demo at https://demo.untl.fyi/ runs without one.

## Evaluation license

`licensing/evaluation.license` is a free evaluation license for judges, reviewers and anyone trying Untl. It is public on purpose and limited in time: it is signed for the company "Public evaluation (judges and reviewers)" and expires on 18 Jan 2027 (`expires_at` 1800256328). Use it as is:

```sh
export UNTL_LICENSE_FILE="$PWD/licensing/evaluation.license"
```

Do not edit or reformat the file: any change breaks the signature. It is for evaluation, not for production use. The rule below to never commit a license applies to company licenses, not to this file. The repository ignores `*.license` files; this one file is added on purpose.

## Ask for a commercial license

Production use needs a license issued for your company. To ask for one, open a GitHub issue on wicolian/untl titled "License request". Do not put secrets or private details in the issue.

## Run a licensed installation

1. Get a license issued for your company (see above). Copy the original file to a private directory outside the source checkout. Limit access to the service user. In a container, mount it read-only at runtime.
2. Set `UNTL_LICENSE_FILE` to the absolute path of that file in your service manager. The setting holds a path. Never commit a company license or bake it into a public image.
3. Start the operator with a correctly set UTC clock. A missing, unreadable, invalid, future-dated or expired license stops startup. The verifier accepts the issue time and excludes the expiration instant.
4. To renew, atomically replace the file with a signed replacement and restart the operator. An invalid license does not delete stored results.

The public key in `issuer.der` is an Ed25519 SubjectPublicKeyInfo in DER format. Each file contains compact UTF-8 JSON on the first line and its Ed25519 signature in hexadecimal on the second. The signed fields are the product identifier, company, license ID, issue time and expiration time. Both times are Unix seconds. Editing or reformatting the JSON invalidates the signature.

## Issue a license

The following step is for the publisher on its private signing machine. The signing key belongs only on that machine. Never send it to an operator, include it in a build or add it to a deployment bundle.

After confirming the purchase, run the issuer with Python 3 and OpenSSL 3.

```sh
python3 licensing/issue.py --company "Example Company" --days 365
```

The issuer expects the matching private key at `~/.config/untl-nexus/licensing/issuer.pem`. The directory and key must be accessible only to their owner. It creates a new owner-only file in that directory named after a random license ID. It refuses to overwrite files or sign with an unrelated key. Send only the resulting license file through a private channel. The issuer does not process payments.

## Enforcement limits

This is a source-available distribution. Publishing source lets operators inspect the implementation. It also lets them modify their own builds. Signatures authenticate issued files for the official build, but cannot prevent someone from changing the verifier, redistributing a license or altering the host clock. The license identifies a company and a term. It does not count machines, check for revocation or enforce seat limits. A running process checks again on restart. Existing guest deployments follow their own deadlines.

If the issuer key changes, publish a release with the replacement public key and coordinate replacement licenses before upgrading operators. Keep the old key recoverable in an approved private backup until the transition is complete.
