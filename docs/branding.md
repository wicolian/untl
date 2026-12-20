# White-label branding

Apps you embed in your product or run on your own subdomain can look like your product instead of Untl. Set the brand once for the workspace in **Settings > Brand**; every page your end users see picks it up.

## What you can set

| Setting | Allowed values |
|---|---|
| Name | 1 to 60 characters on one line. Shown next to the logo, in page titles and as the sign-in email's sender name. |
| Logo | A PNG, JPEG or WebP upload under 48 KB, or an `https://` address. SVG is refused because it can carry script. |
| Accent colour | Six hex digits, such as `#0f766e`. Button text is picked for you (white, ink or black) so it always reaches 4.5:1 contrast. Studio warns when the colour is too light to read as text on white. |
| Secondary, text and surface colours | Optional six hex digits each. They colour the page's secondary accents, text and background when a page uses them. |
| Corners | 0 to 24 pixels. Studio offers Square, 4, 8, 12 and 20. |
| Font | Geist, System, Rounded, Serif or Mono. Each maps to a fixed font stack. |
| Font note | Up to 240 characters, for example which bundled font replaced the brand's own font. The builder reads it when it writes apps. |
| Voice for copy | Up to 400 characters on how the brand sounds. The builder uses it for labels, empty states and messages in apps it generates. |
| Appearance | Light, Dark, or Device (follows the visitor's system setting). |
| Show "Powered by Untl" | On by default. Turn it off to hide the line under the app and the sign-in card. |

## Import your brand

In **Settings > Brand**, or from the builder chat ("use acme.com's brand") or a brand guidelines PDF attached in the chat:

1. **From a website.** Enter a domain such as `acme.com`. Untl fetches the public homepage server-side over HTTPS only, refuses private, loopback, link-local and cloud metadata addresses (including redirects to them), caps the page at 2 MB and times out after 8 seconds. It reads the theme colour, CSS custom properties and most-used colours, fonts (font-family, Google Fonts links and @font-face names), logo (apple-touch-icon, a logo image in the header, og:image as fallback), favicon, site name and hero copy.
2. **From brand guidelines.** Upload a PDF under 2.5 MB, a plain text file, or paste the text. Untl reads hex and rgb colours, font names, logo rules and voice notes.
3. **Clean tokens.** When a model is available, Nexus turns the raw reading into tokens: accent, secondary, ink, surface, corner radius feel, a font pairing (an unknown or paid font is mapped to the closest bundled font and the note says so) and voice notes. Without a model, the deterministic reading is shown.
4. **Review.** Studio shows the extracted brand as a live preview with swatches, fonts, logo and voice, each editable. Nothing is saved until you click **Apply brand**.

Generated apps use the workspace brand: the builder writes the brand colours, radius and font into the app's theme, puts the logo in the app header and writes copy in the brand's voice. Existing apps pick up the new brand colours, corners and font when their pages are served, and can be re-themed on the next build.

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
POST /api/brand/import  {"url":"acme.com"}              # read a website, returns a proposal (saves nothing)
POST /api/brand/import  {"pdf":"<base64>","filename":"acme-guidelines.pdf"}
POST /api/brand/import  {"text":"Primary colour #1a1a1a ..."}
```

A refused value answers 400 with a message naming the setting.
