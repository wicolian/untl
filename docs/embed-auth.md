# Embed with your users

Put an Untl app inside your product with each end user already signed in.
Your backend mints a short-lived token for the person who is signed in to your
product, the embed script passes it to Untl, and Untl opens the app as that
person. The app's row rule applies, so each person sees only their rows.

This works on the hosted runtime (`run.untl.fyi`) and on an own server. No new
environment variable is needed.

## Flow

```
your backend --(mint JWT)--> your page --(embed script, data-token)--> Untl iframe
Untl verifies signature, aud, exp, iat skew and jti (single use)
Untl exchanges it once for a short session bound to the token's exp
the app calls /api/share/<token>/tables/... and /fn/... with that session
Untl applies the app's row rule to every read and write
```

The token travels in the iframe URL fragment (`#untl-embed=...`), which the
browser never sends to a server, and the page removes it from the address bar
right after the exchange.

## Set it up

1. Open the app in Studio and open **Access**. Under **Embed with your users**,
   choose one of:
   - **Create embed secret**: Untl shows a 256-bit secret once. Copy it then;
     Untl never shows it again. Tokens are HS256 signed with this secret.
   - **Use my own keys (RS256)**: enter the `https` address of your public
     JWKS. Tokens are RS256 signed with your private key and must carry a
     `kid` that names one of those keys (or your JWKS must hold exactly one
     usable RSA key).
2. Allow your site to frame the app. In the app file add your origin under
   `embed.origins`, for example `embed: { origins: ["https://app.yourproduct.com"] }`.
   The existing "Embed in a website" section shows the allowed addresses.
3. Put the embed script where the app belongs and set `data-token` to the
   token your backend minted for the signed-in user:

```html
<script src="https://run.untl.fyi/embed.js"
  data-app="<app share token>" data-token="<JWT>" async></script>
```

On an own server, use that server's origin for the script address instead of
`https://run.untl.fyi`.

## Token

A compact JWS. Header `alg` must match the app's mode (`HS256` or `RS256`);
for RS256, `kid` names the key. Claims:

| Claim | Required | Rule |
|---|---|---|
| `sub` | yes | Your stable user id. Short text, up to 255 bytes. |
| `email` | yes | The end user's email. Lowercased for matching. |
| `company` (or `tenant`) | no | Text up to 200 bytes. Joins the companies found in the app's CRM contact object for the company row rule. |
| `aud` | yes | The app id (shown in the Studio address and in the snippet's comments). A string equal to the app id, or an array that contains it. |
| `iat` | yes | Unix seconds. Not more than 60 seconds in the future. |
| `exp` | yes | Unix seconds. Must be in the future and at most one hour after `iat`. |
| `jti` | yes | A unique id, up to 200 bytes. Each `jti` works once per app. |
| `nbf` | no | Unix seconds. Not more than 60 seconds in the future. |

Clock skew allowed: 60 seconds on `iat` and `nbf`.

A token is refused when the signature is wrong, the `alg` does not match the
configured mode, `aud` is another app, it is expired or lives longer than one
hour, `iat` is too far ahead, or its `jti` was already used. All of those
return 401 with a plain message. A token for an app whose embed sign-in is
turned off returns 403.

## Mint the token

Node (`jsonwebtoken`):

```js
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const now = Math.floor(Date.now() / 1000);
const token = jwt.sign(
  { sub: user.id, email: user.email, company: user.company },
  process.env.UNTL_EMBED_SECRET,
  {
    algorithm: "HS256",
    audience: process.env.UNTL_APP_ID,
    issuedAt: now,
    expiresIn: 900,
    jwtid: crypto.randomUUID(),
  }
);
```

Python (`PyJWT`):

```python
import os, time, uuid, jwt

now = int(time.time())
token = jwt.encode(
    {
        "sub": user_id,
        "email": email,
        "company": company,
        "aud": os.environ["UNTL_APP_ID"],
        "iat": now,
        "exp": now + 900,
        "jti": str(uuid.uuid4()),
    },
    os.environ["UNTL_EMBED_SECRET"],
    algorithm="HS256",
)
```

Go (`golang-jwt/jwt/v5`):

```go
claims := jwt.MapClaims{
    "sub": userID, "email": email, "company": company,
    "aud": appID, "iat": time.Now().Unix(),
    "exp": time.Now().Add(15 * time.Minute).Unix(),
    "jti": uuid.NewString(),
}
token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
signed, err := token.SignedString([]byte(os.Getenv("UNTL_EMBED_SECRET")))
```

For RS256, use `algorithm: "RS256"`, sign with your private key, and set
`kid` in the header. The Studio snippets show the RS256 form for each language.

## Session, rotation and turning it off

The first call with a token is `POST /api/share/<app share token>/embed/session`
with `{"token": "<JWT>"}`. Untl checks it and consumes the `jti`, then returns
a random session bound to the app, the person, the current embed setting and
the token's `exp`. The page sends that session as `Authorization: Bearer ...`
on table and function calls. Every table read and write and every function
call then runs as that signed-in person under the app's row rule (email,
domain, company or list). A link call without a session keeps today's link
behaviour: all rows when no rule matches people, no rows when one does.

**Rotate secret** replaces the secret, invalidates every token signed with the
old one and ends every open session. **Turn off** does the same and refuses new
token exchanges until a secret or JWKS is set again.

An older unsealed secret in the Studio database is sealed on its first read.
The signing value and key version stay the same, so this does not end sessions.

The secret is returned only by the create or rotate call. Status reads return
only whether it is configured, the mode, the JWKS address (if any) and the
dates.

## Where it is implemented

- `src/embed_token.rs`: secret storage, HS256 and RS256 verification, claims
  checks, replay cache, sessions, and the owner and share routes for the own
  server. Row scoping joins in `src/rows.rs` (`Viewer::Embed`) and
  `src/tables.rs`.
- `runtime/embed_token.js` and `runtime/index.js`: the same checks and session
  exchange on the hosted runtime, with the replay and session items in
  `runtime/dynamo.js` and `runtime/local.js`. The owner server pushes the
  setting to the hosted runtime with the `embed-auth` control operation.
- `web/public/embed.js`: passes `data-token` to the frame.
- `web/src/EmbedAuth.tsx`: the Access block, snippets and `SharedEmbed` boot.
