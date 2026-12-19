# OAuth gateway: one-click connects, tokens never touch apps

Untl connects a SaaS source once to the workspace, and every app and agent borrows it. The gateway holds the OAuth tokens, refreshes them, revokes them on disconnect, and flags broken connections. Pages, apps, guests, records and the model never receive a token.

## Providers

| Provider | Source | Scope |
|---|---|---|
| `hubspot` | HubSpot CRM | contacts, companies and deals (read) |
| `salesforce` | Salesforce | `api refresh_token` |
| `google` | Google Sheets | `spreadsheets.readonly` |

Each provider is configured on the server with two environment variables. The values are secrets: keep them in the service's secret store, never in code or a page.

| Provider | Client id | Client secret |
|---|---|---|
| HubSpot | `UNTL_OAUTH_HUBSPOT_CLIENT_ID` | `UNTL_OAUTH_HUBSPOT_CLIENT_SECRET` |
| Salesforce | `UNTL_OAUTH_SALESFORCE_CLIENT_ID` | `UNTL_OAUTH_SALESFORCE_CLIENT_SECRET` |
| Google Sheets | `UNTL_OAUTH_GOOGLE_CLIENT_ID` | `UNTL_OAUTH_GOOGLE_CLIENT_SECRET` |

Optional:

- `UNTL_OAUTH_<PROVIDER>_SCOPE` overrides the default scope for one provider.
- `UNTL_OAUTH_BASE_URL` is the public address of this Untl server, used for the callback address and for the reconnect link in notices. Without it the server uses the request's own host and scheme.
- `UNTL_SLACK_WEBHOOK_URL` is a Slack incoming webhook for the channel paired with Untl. Connection notices go there when a Slack account is paired with the workspace. Untl's Slack app is Socket Mode and does not expose an outbound API, so the webhook is the outbound path.

In the provider's app settings, register this callback address:

```
https://<your-untl-host>/api/oauth/<provider>/callback
```

Use the exact host the person opens Untl on. A provider without its two environment variables is shown in Connections as "Ask your admin to set up <provider>." and has no connect button.

## The flow

1. `POST /api/oauth/{provider}/start` (owner or builder, same-origin) creates a random state and a PKCE verifier, stores the state hashed, the verifier encrypted, and the signed-in session digest. The state expires after 10 minutes. It returns `{"url": "<provider authorize url>"}`.
2. The browser goes to the provider's fixed authorize host with `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge` and `code_challenge_method=S256`. Google also gets `access_type=offline` and `prompt=consent` so a reconnect returns a refresh token.
3. The provider sends the person back to `GET /api/oauth/{provider}/callback?code=...&state=...`. This is the only OAuth route exempt from the same-origin check, because the provider navigates there by a top-level link.
4. The server burns the state before anything else, then checks it: it must exist, be unexpired, belong to this provider, the same workspace and the same session, and carry a non-empty PKCE verifier. A missing, reused, expired or mismatched state is refused.
5. The code is exchanged at the provider's fixed token host with `code_verifier`, client id and secret. The tokens are encrypted at rest with the connection secret key (AES-256-GCM, `UNTL_CONNECTORS_KEY` or the local key file, the same as every other connector secret). Only a non-secret label (for example the HubSpot domain or the Salesforce host) is stored in the clear.
6. The callback answers with a plain page that sends the person back to `/?oauth=<provider>&result=connected#data`. Tokens never appear in the URL, the page, the status reply or any log.

Provider hosts are fixed in `src/oauth.rs`:

| Provider | Authorize | Token | Revoke |
|---|---|---|---|
| HubSpot | `app.hubspot.com/oauth/authorize` | `api.hubapi.com/oauth/v1/token` | `DELETE api.hubapi.com/oauth/v1/refresh-tokens/{token}` |
| Salesforce | `login.salesforce.com/services/oauth2/authorize` | `login.salesforce.com/services/oauth2/token` | `POST login.salesforce.com/services/oauth2/revoke` |
| Google Sheets | `accounts.google.com/o/oauth2/v2/auth` | `oauth2.googleapis.com/token` | `POST oauth2.googleapis.com/revoke` |

Every outbound call refuses redirects, is capped in size and time, and never forwards provider error bodies to the page.

## Using a connection

`oauth::fresh_token(db, workspace, provider, force)` returns a current access token. It refreshes shortly before expiry. `oauth::get_json(db, workspace, provider, url)` calls a provider API host with that token: a 401 refreshes the token once and retries the call once. A second 401, or a refused refresh, marks the connection expired.

The allowed API hosts are `api.hubapi.com` for HubSpot, `sheets.googleapis.com` for Google Sheets, and the Salesforce `instance_url` host (an `https` host under `salesforce.com`) returned at connect time.

## Disconnect

`POST /api/oauth/{provider}/disconnect` (owner or builder) calls the provider's revoke endpoint with the refresh token (or the access token when there is no refresh token), then deletes the stored connection. The provider call is best effort: the local connection is removed even when the provider cannot be reached.

## Health and notices

`GET /api/oauth/status` returns, for each provider, `configured`, `status` (`connected`, `expired` or `missing`) and `label`. It never returns a token. Viewers may read it; only owners and builders may connect, check or disconnect.

`POST /api/oauth/check` (owner or builder) probes each connected provider live: HubSpot through its token info endpoint, Salesforce through its limits endpoint, Google Sheets by refreshing its token. A failed refresh sets the connection to `expired` and sends one email and one Slack message (when a Slack account is paired and `UNTL_SLACK_WEBHOOK_URL` is set) with a reconnect link back to Connections. Notices are rate-limited to one per connection per 24 hours, and a reconnect clears the limit.

Email uses the existing Amazon SES path: on the hosted stack the operator invokes the runtime Lambda with `{"op":"notify", ...}`, which calls `sendNotice` in `runtime/ses.js` from `UNTL_SITE_FROM`. On a local or self-hosted server with no mail sender the notice is logged and nothing is sent, the same as sign-in codes.

`oauth::health(conn, workspace)` returns the same status rows as plain values for the source health dots.

## UI

`web/src/OAuthButton.tsx` is the connect button for one provider. Mount it on the Connections page:

```tsx
import OAuthButton from "./OAuthButton";

<OAuthButton provider="hubspot" />
```

It shows "Connect with HubSpot" when the provider is configured and not connected, "Reconnect with HubSpot" when the connection expired or is connected, "Disconnect" when connected, and "Ask your admin to set up HubSpot." when the server has no client id and secret for that provider. After the callback returns to `#data`, it shows a short status line.

## Tests

`src/oauth.rs` tests run against a fake OAuth server: state mismatch, session mismatch, reuse and expiry are refused; the PKCE verifier is required and must match the challenge; tokens are encrypted at rest and never returned to the page; refresh happens before expiry and once on a 401 then retries once; disconnect calls revoke; a viewer cannot connect; an unconfigured provider asks for admin setup.
