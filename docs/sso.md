# Single sign-on (OIDC)

Self-hosted Untl, and the Enterprise plan, can sign people in through the
company identity provider with OpenID Connect. Any provider that publishes
`/.well-known/openid-configuration` works (Okta, Microsoft Entra ID, Google
Workspace, Keycloak, Auth0 and others).

## Set it up

1. In your identity provider, create a web application (confidential client)
   with the redirect URI `https://<your Untl host>/api/sso/callback` and the
   scopes `openid email profile`.
2. In Untl, an owner opens Settings > Members > Single sign-on and enters the
   issuer URL, client ID, client secret and the one email domain that signs in
   this way (for example `example.com`).
3. Optional: turn on "New people from this domain join as viewers". When it is
   off, only people who are already members (or the owner) can sign in with SSO.
4. On the sign-in page people type their work email and choose Sign in with SSO.

Untl reads the provider's discovery document when the owner saves, and refuses
it unless the issuer matches and every endpoint uses HTTPS. Every call to the
provider (discovery, token, keys) resolves the host first, refuses cloud
metadata addresses, and connects only to the address it checked. A provider
on your own network (private address) is allowed on self-host. The client
secret is encrypted at rest with the server key, like connection secrets, and
is never sent back to the browser. One domain belongs to one workspace on a
server.

## What Untl checks

- Authorization code flow with PKCE (S256), a random `state` and a random
  `nonce`. The state works once and for 10 minutes.
- The ID token signature against the provider's JWKS (RS256, PS256 or ES256).
  Keys are cached for an hour and fetched again once if a token does not verify,
  so key rotation works without a restart.
- `iss` equals the saved issuer, `aud` contains the client ID, `exp` is in the
  future, and `nonce` equals the one sent.
- The token has an `email`, `email_verified` is not false, and the email is in
  the saved domain.
- The callback must come back to the browser that started the sign-in: a
  short-lived `untl_sso` cookie (HttpOnly, SameSite=Lax, 10 minutes) is checked
  against the stored state, so a callback link from someone else's sign-in
  signs nobody in.
- The email is then mapped to the owner or an existing member. A new person
  (no account on this server yet) joins as a viewer only when the owner turned
  that on. An account that already exists on the server but is not a member is
  refused: it must accept an invite with its own sign-in first. Every SSO
  sign-in and join goes to the audit log.
- An SSO session reaches only the workspace whose provider issued it. It
  cannot switch to the person's other workspaces or accept invites; for that
  they sign in with their email and password.

A failed sign-in returns to the sign-in page with a short message and no
session.

## Hosted Untl

Hosted workspaces (app.untl.fyi) do not offer SSO yet: the settings routes
answer 404 `SSO_UNAVAILABLE`, and Settings shows how to reach us for the
Enterprise plan.

## Implementation

`src/sso.rs`, using the `openidconnect` crate for ID token verification and
PKCE. Tests in `src/team_tests.rs` run a local fake provider with its own
signing key and check that a wrong audience, wrong issuer, expired token, bad
signature or wrong nonce is refused, that a callback works only in the browser
that started it, and that an outside account is never signed in or joined.
