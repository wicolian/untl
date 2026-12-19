# White-label branding

Apps you embed in your product or run on your own subdomain can look like your product instead of Untl. Set the brand once for the workspace in **Settings > Brand**; every page your end users see picks it up.

## What you can set

| Setting | Allowed values |
|---|---|
| Name | 1 to 60 characters on one line. Shown next to the logo, in page titles and as the sign-in email's sender name. |
| Logo | A PNG, JPEG or WebP upload under 48 KB, or an `https://` address. SVG is refused because it can carry script. |
| Accent colour | Six hex digits, such as `#0f766e`. Button text is picked for you (white, ink or black) so it always reaches 4.5:1 contrast. Studio warns when the colour is too light to read as text on white. |
| Corners | 0 to 24 pixels. Studio offers Square, 4, 8, 12 and 20. |
| Font | Geist, System, Rounded, Serif or Mono. Each maps to a fixed font stack. |
| Appearance | Light, Dark, or Device (follows the visitor's system setting). |
| Show "Powered by Untl" | On by default. Turn it off to hide the line under the app and the sign-in card. |

The preview in Settings shows an app card and the sign-in page in the chosen brand as you edit. **Remove brand** returns every page to the Untl look.

## Where it shows

| Page | What changes |
|---|---|
| Embedded app (`/embed/{id}` on the hosted runtime, `/a/{token}` framed by your site on an own server) | Accent, corners, font and appearance; your logo and name replace the Untl mark; "Powered by Untl" under the app when on. |
| App on your own domain, and its email sign-in page | Same as above. The sign-in card shows your logo and name above "Sign in to". |
| Shared links (`/a/{token}`), and guest links (`/g/{token}`) on an own server | Same as above. Guest pages show your mark in the header and your name in the tab title. |
| Sign-in code email (hosted) | The subject reads "123456 is your sign-in code for Acme" and the sender name is your brand name. The sending address and domain do not change. |

The Studio itself is never branded.

## How it is kept safe

- Every value is checked on save against the table above; unknown settings are refused. The runtime checks the brand again when an app is launched.
- The server writes the brand into the page itself: CSS variables built only from the checked colour, radius and font key, and one meta tag whose JSON is HTML-escaped. A name such as `</style><script>` is shown as text and never becomes markup. No setting accepts CSS or script.
- The brand belongs to the workspace. A page looks up the brand of the workspace that owns the app (or guest link) it serves, so one workspace's brand never appears on another workspace's app.
- Logos load with `referrerpolicy="no-referrer"`, so the logo host does not learn which app was opened.

## Hosted and own server

On an own server the brand is read when each page is served, so a change shows on the next page load.

On the hosted service the brand travels with the app when it is launched. Apps launched before you changed the brand keep the earlier brand until you launch them again.

## API

Signed in as the workspace owner:

```sh
GET  /api/brand                    # {"brand": {...} | null, "contrast": {...}}
POST /api/brand  {"name":"Acme","logo":null,"accent":"#0f766e","radius":8,"font":"system","mode":"light","powered":true}
POST /api/brand  {"clear":true}    # remove the brand
```

A refused value answers 400 with a message naming the setting.
