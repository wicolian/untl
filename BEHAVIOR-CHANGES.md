# Behavior changes

Changes that alter what an existing user sees or what a stored setting does. Newest first.

## 2026-12-21: Demo story apps let a judge sign in as a sample person on the public link

**Before:** On a demo workspace, the public link of the seeded story apps (Northwind: usage dashboard, Globex: approval flow) showed no rows to a judge, because the row rule needs a signed-in person. The judge could only see each person's rows through the owner's View as tool.

**After:** In a demo workspace only, the public link of those two live seeded story apps shows a small block: "Demo: sign in as a sample person" with "Continue as ana@northwind.example" and "Continue as ben@globex.example". Choosing one gives a short-lived session as that fixed story person, scoped to that one app and marked as demo in the session and in Activity; the normal row rule then decides the rows (Ana sees 6 Northwind usage rows, Ben sees 4 Globex rows on the dashboard). The page shows "Signed in as ..." with Switch and Sign out. Real workspaces, ended apps and every non-story app do not offer the option and the server refuses a demo-identity request for them. No new environment variable.

The hosted demo link opens the story on `run.untl.fyi`. The Rust proxy forwards a demo session only after checking the app and person. Each app allows ten sample sign-ins per ten seconds. Activity records at most one open per sample person per app in a rolling hour.

**Who sees it:** judges and anyone opening the public link of a live seeded story app in a demo workspace (demo.untl.fyi or a local run with `UNTL_WORKSPACE_SCOPE=demo:local`).

**Why:** a judge should experience being the prospect on the public link, not only through View as. Tests: `src/demo.rs` (Ana gets only Northwind rows through a demo session; a demo-identity request for a real workspace, a non-story app or a non-story email is refused).

## 2026-12-21: Allow embed sites from the Access sheet

**Before:** Allowing a site to embed an app meant editing `embed.origins` in the app file, and the Access sheet showed two separate embed blocks that overflowed sideways.

**After:** Access > Where > Embed in your product or site has one sequence: allow a site with a field and an Add button (saved by `POST /api/apps/{id}/embed-origins`, owner only), copy the tag, then optionally sign users in with an embed secret. Saved sites also go into the newest project version so the next release keeps them. The sheet no longer scrolls sideways, the code boxes scroll inside themselves and are syntax highlighted, and the disclosure only shows a focus ring for keyboard focus.

**Who sees it:** People embedding an app in another product from Studio's Access sheet.

**Why:** A non-programmer should not have to edit a file to allow a site, and the section was cut off inside the sheet.

## 2026-12-21: Hosted builds look at the rendered app

**Before:** On the hosted site the builder's visual review silently did nothing, because the operator Lambda had no browser to take screenshots. Hosted builds skipped the 1440 and 390 checks and needed more revisions to get a good screen.

**After:** Hosted builds render the built app in a separate screenshot renderer Lambda (`untl-vision-v1`), measure it at 1440x900 and 390x844 and send the shots to Nexus Auto. Concrete issues go back to the builder for one repair round. The Thinking block says "Looked at the app" when Nexus Auto reviewed the screenshots and "Checked the app layout" when only the measured checks ran. A render failure still never fails a build. Self-hosted and local builds keep using `agent-browser`.

**Who sees it:** People building apps in hosted Studio and on the hosted demo.

**Why:** Reviewing the rendered screen catches spacing, contrast, overflow and empty-area problems that the source checks miss.

## 2026-12-20: Smaller Recall search index

**Before:** Recall stored each message or call passage ID twice for every distinct word. Long IDs could fill a hosted workspace and block every save.

**After:** Each word points to a short number. On first open, Untl rebuilds the old index from saved lists and reclaims the unused space. Search results and source links stay the same.

**Who sees it:** People with saved message or call lists, especially those near the hosted workspace limit.

**Why:** The hosted service stores the entire compressed database, including its search index.

## 2026-12-20: Larger hosted workspaces

Studio and background builds now save workspaces up to 128 MB before compression. Snapshots that exceed nine 340 KB compressed chunks or 32 MB before compression use private S3 storage. Smaller snapshots keep the existing DynamoDB format. A save over 128 MB still returns 413 and leaves the last saved version intact. Demo access still expires after 24 hours. Self-hosted workspaces are unchanged.

## 2026-12-20: Labelled writes in builder projects

**Before:** An app could save a score or a registration while its project's actions list showed no writes.

**After:** On build, Untl lists local writes alongside connector posts in `src/untl.json`. It keeps the function's label or turns a name like `save_score` into “Save score”. Removing the write removes its generated entry. Only connector posts use `act()`. Function roles and write limits stay with the function.

**Who sees it:** People building or editing React projects in Studio and reading their source.

**Why:** A project's action list should describe what it can save without requiring an external connection.

## 2026-12-20: Studio build progress

- Studio groups the builder's steps into expandable stages. A running build can show the latest passing preview before the final version is saved. Intermediate previews run inside the preview frame with in-memory tables. Changes made there do not carry over to the next build.
- A new Studio request starts from its own description, even when attached data matches a starter. Opening a template still creates a project with that template.

## 2026-12-20: Workspace sharing, signed-in viewer identity and private previews (branch feat/team-share)

**Before:** Publish offered only "Anyone with the link" (public) or "Assigned people" (a 64-character Account ID per
person, shown nowhere in Settings). A team app could not be shared with the workspace. "Try it privately first" was
greyed out whenever the public consent was unchecked or assigned access was incomplete. Apps had no signed-in viewer,
so saves were stamped "by team" and owner pickers listed nobody. The Publish panel said "Reads nothing from your map"
while the app read attached lists, and "Until" defaulted to one day outside the demo.

**After:** Publish has a third option, "People in this workspace": the app's link opens only for signed-in members of
the app's workspace (owner, builder or viewer), and anyone else gets 401 without a session or 403 from another
workspace, with no member list or email in the answer. Assigned people and the Account ID path are unchanged.
"Try it privately first" publishes an owner-only preview link (`shareWith: "owner"`) that only workspace owners can
open, without needing the public consent. For workspace and owner shared apps the page receives `window.untl.user`
(`{id, name, email, role}`, the member's stable id and workspace role) and `window.untl.people` (the people who can
open that app, by name and email; owners only for a preview), and server actions and table functions run as that
member (caller role and email; `_untlUser` on the hosted runtime). The builder library adds `viewer()`, `viewerName()`
and `people()`, and the builder, skill and generator prompts stamp writes with the signed-in person and build owner
pickers from the people who can open the app. Public link viewers and guests receive neither `user` nor `people`.
Workspace-shared hosted apps open on the Studio origin; the runtime accepts their share calls only with a short-lived
viewer session minted by the private operator and refuses anonymous calls. Sharing is refused at publish together
with assigned access, embeds, custom domains, AI steps, the assistant or sign-in imports. The Publish panel now counts
the attached lists it reads, and "Until" defaults to one week outside demo workspaces (demo keeps 24 hours).

**Who sees it:** workspace members opening an app shared with the workspace; workspace owners opening a private
preview; anonymous visitors of a workspace-shared link now see "Sign in to open this app" instead of the app; public
link apps are unchanged.

**Why:** findings 3, 4, 5 and P2 27 from the team test run. Boundary tests: `src/share_tests.rs` (anonymous, outsider
and a refused member get no people list; fails on the old code), runtime `test.cjs` (workspace share refuses anonymous
calls and passes the viewer to server actions), `web/tests/frameBoot.test.ts` (viewer and people only with identity).

## 2026-12-20: Check generated apps before saving a build

- React builds now mount with empty data in a disposable sandbox and try one enabled button. A crash or an empty root goes back to the builder for repair within the same request. WebGL and real data still need a browser check.
- New code uses UntlRow for data and TableRow for the UI. Existing type imports keep working. Customer onboarding no longer treats the first unrelated list as customers.
- Deploy the sandbox image before the builder. Local runners also need `npm ci --ignore-scripts` in `sandbox`.
- Studio saves preview rows and shared state in IndexedDB by workspace, project and version. Reloading keeps changes, including an emptied table. Reset preview data starts that version over. Publishing, discarding the draft, deleting its app or signing out clears browser preview data. Publishing never copies test rows into live tables. When browser storage is unavailable, rows last until the preview reloads.

## 2026-12-20: connector fixes: OpenAPI envelopes, MCP OAuth, Slack scopes and names, Linear and PostHog fields, linking sources (branch fix/connectors)

**Before:** the Product API connector listed only GET endpoints whose OpenAPI schema described a bare array or a single-property wrapper, so APIs with no response schemas (or common envelopes such as `{"data": [...]}`) showed zero usable endpoints, and the bearer token field cleared after an error. The MCP connector took a bearer token only. Slack's missing-scope error repeated direct message scopes (`im:read`, `mpim:read`), and authors fell back to raw member ids when Slack refused `users.info`. Saving a source left its card saying Connect and Source health stale with no confirmation. The approve-fields form showed its error before any input and defaulted the unique key to No key. Linear had no team filter, showed raw priority numbers, and had no labels, project or description. PostHog asked for a project id by hand and only summarized per event. There was no way to link two sources from Attach data or the map header. A need card said Connect Linear even when Linear was already connected. Copy fixes: "a Ops console", inconsistent onboarding link copy, the Connections page titled Data and the Import nav label, CSV default name and placeholder, and connector buttons all labelled Connect.

**After:** OpenAPI lists GET endpoints with or without a response schema and finds the list inside `data`, `items`, `results`, `records`, `rows`, `values`, `nodes`, `list` or `content` (nested one level too); when an answer has several lists the person picks the path. The bearer token stays in the form after an error. MCP servers can sign in with OAuth per the MCP authorization spec (protected resource metadata, authorization server metadata, dynamic client registration, PKCE S256, `resource`), with bearer tokens kept as an option; tokens are sealed like the others and refresh before expiry or on refusal. Slack errors name only channel scopes, and authors resolve to display names (or ask for `users:read`). Saving a source shows a confirmation, refreshes health, and the card shows Saved or Working. The approve-fields form validates on submit and defaults the unique key to the first approved unique field. Linear adds a team picker, priority labels (Urgent, High, Medium, Low, No priority), labels, project and description. PostHog lists projects from the key and summarizes per event or per company or group. Attach data and the map offer Link two sources using the existing link dialog, with name matching that ignores case and spacing. A need card for an already connected service shows Connected (or says write access is not set up) instead of a dead-end button. Settings names its section Connections, the Import nav reads Import app, and each connector button has its own accessible name.

**Who sees it:** anyone connecting sources in Settings > Connections, the Business map or Attach data; existing saved lists keep refreshing with the same origins.

**Why:** findings 6, 7, 8, 9, 10, 11, 12, 13, 14, 21, 22, 23, 24 and 28 from the team test on 20 Dec 2026. Tests: `src/sources_tests.rs` (OpenAPI envelopes, ambiguous path choice, MCP OAuth discovery, registration, PKCE, sealed tokens and SSRF refusal), `src/inbound_tests.rs` (Slack channel-only scopes and author names), `src/inbound_extra_tests.rs` (Linear team filter, labels, priority and description; PostHog projects and group summary).

## 2026-12-20: Demo planning, saved results and Studio previews

- In a hosted demo, planning returns the generation slot that approval needs. The shared daily limit still counts each call. Date-based plans and imports respect the demo expiry.
- When a hosted app closes, the owner keeps its final app table rows in Results and can open them from the Business map. Closed guest links stay closed. Deploy the guest runtime before the operator so it can return the rows. Apps retired by an earlier operator are not backfilled.
- A generic registration request no longer selects a partner summit starter. A plan with no starter stays blank. Studio previews follow the editor theme, and Gallery separates workspace examples from public templates.

## 2026-12-20: brand import from a website, PDF or pasted guidelines (branch feat/brand-import)

**Before:** the workspace brand in Settings > Brand was typed in by hand (name, logo, accent, corners, font, appearance). The builder ignored the workspace brand: it chose its own theme and copy, and an imported brand could not reach generated apps.

**After:** Settings > Brand and the builder chat can import a brand in one step from a public website (`POST /api/brand/import`, HTTPS only, private, loopback, link-local and metadata addresses refused on every redirect, 2 MB and 8 second caps), a brand guidelines PDF (under 2.5 MB) or pasted text. Deterministic extraction reads colours, fonts, logo, name, hero copy, logo rules and voice; Nexus, when available, cleans them into tokens and maps a paid or unknown font to a bundled one with a note. The review step shows the Brand page live preview with swatches, fonts, logo and voice, each editable; nothing is saved until Apply, which calls the existing `POST /api/brand`. The brand schema gains optional secondary, ink and surface colours, a font note and voice notes; old stored brands and old clients keep working with defaults. The builder now writes the workspace brand's colours, radius and font into src/untl.json theme, puts the logo in the app header and uses the voice for copy; the brand CSS variables also set the app theme tokens so existing apps pick up the new brand when served. On hosted, the operator passes Nexus to `/api/brand/import` and the runtime accepts the extended brand fields. No new required environment variable.

**Who sees it:** workspace owners importing a brand; apps generated or re-built after a brand is set; end-user pages served with the workspace brand.

**Why:** brief "Untl is the map of a business, so its apps should look like that business". Tests: `src/brand_import.rs` (public HTTPS and redirect safety, HTML fixture extraction, guidelines text extraction), existing brand, site and runtime brand tests unchanged.

## 2026-12-20: review fixes: preview builds, builder Plan mode, AG-UI event sync, Mobbin references (branch fix/review-findings)

**Before:** an anonymous preview workspace (try before signup on app.untl.fyi, or `POST /api/try` on self-host) could not build at all: Studio builds through `POST /api/agui/run` and both sandbox guards refused it (and Stop) with "Create a free account to connect sources." A Builder-role member got "Your role in this workspace cannot do this" from Plan mode, and the intent step silently never ran for them. Two hosted pollers of one AG-UI run could overwrite each other's stored events, so the stored list and its cursor could shrink. In Connections a preview visitor saw "Could not check Mobbin", and the card did not say that members' plans and builds use the workspace's Mobbin connection. Mobbin references failed with no trace: every error was dropped, the search used Mobbin deep search (AI scored, slow, 5 AI credits) inside a 4 second budget that also covered the token refresh, sent a fixed MCP protocol version instead of the one the server chose, and the operator forwarded no Mobbin log line.

**After:** the preview may start an AG-UI run and stop it (`POST /api/agui/run`, `POST /api/agui/runs/{id}/cancel`); events stay a GET; publishing and outside sources stay closed; the build slot, demo allowance and 24 hour expiry are the same as for `/api/builds`. Builders may call `/api/builder/plan` and `/api/builder/intent`; viewers still may not. The hosted AG-UI event write is conditional on the version the poll read, and a poll that lost the race re-reads and derives on top of the newer list. The Mobbin card in a preview says "Sign up to connect Mobbin." and states that it is a workspace connection used by anyone who can build. Mobbin search uses standard mode (no AI credits), sends the negotiated protocol version, reads server-sent events per the spec (multi-line data, streams left open), falls back to Markdown links, has an 8 second budget with the token refresh outside it, runs beside the plan model call in Plan mode, and writes one fixed-field `Mobbin search {...}` line per lookup (status, ms, error kind, card count; never a token or the prompt) that the operator forwards to the service log. A failed plan request still keeps a refreshed Mobbin token.

**Who sees it:** preview visitors (they can build again); Builder-role members (Plan mode works); AG-UI clients polling one run from two places; workspaces with Mobbin connected (references appear when Mobbin answers, and failures show in the service log); the plan model no longer sees the Mobbin digest, the build still does through the plan ticket.

**Why:** findings from the code review of main 3c92bc2 and a live report that Plan never showed Mobbin references on demo.untl.fyi. Boundary tests: `src/demo.rs` (anonymous preview reaches the AG-UI run and cancel handlers, publishing still refused), `operator/verify-growth.cjs` (same for the hosted sandbox guard), `src/members_tests.rs` (builder may plan, viewer may not), `operator/verify-agui.cjs` (a stale poll never shrinks the stored events), `operator/verify-builds.cjs` (a plan reserved between a build and its refund does not take the refund), `web/tests/mobbin.test.ts` (preview shows the sign-up state), `src/oauth/mobbin.rs` (handshake against a local Streamable HTTP fake with SSE answers and `Mcp-Session-Id`; Markdown fallback; the log line holds no secret).

## 2026-12-20: hosted three.js vendor, Nexus 403 retry, demo refund, pointer lock (branch fix/hosted-3d-harness)

**Before:** on the hosted service a three.js app was built with three.js inlined into the page (about 290 to 325 KB), over or at the 300 KB page cap before any real UI, so the builder spent its calls trimming and dropped styles and providers. A Nexus Auto 403 was retried once, then failed with "The provider denied access. Check the key and model permissions." even though a hosted user has no provider key, and a failed build still used one of a demo workspace's five generations. The preview iframe was sandboxed without `allow-pointer-lock`, so first-person apps were stuck on their start screen or could not turn the mouse.

**After:** the hosted guest runtime ships one pinned three.js 0.187.0 build in its own package and serves it from the app's own origin at `/vendor/three@0.187.0-<sha256>.js` with immutable caching. A hosted build loads it there with Subresource Integrity when `UNTL_SANDBOX_KIT` contains `three` and the app imports only the pinned specifiers; the page is about 147 KB instead of about 325 KB, under the 300 KB cap. Self-hosted servers keep the existing vendor-file path. Nexus Auto retries a 403 with the same short backoff on every attempt the try bound allows (three without a backup, two with one), and a persistent 403 shows one plain line ("Nexus Auto refused this request. Nothing was changed. Try again in a moment."). A background build that saves no version (failed, stopped or cancelled) gives its demo generation back; a saved build keeps it and signed-up workspaces are unchanged. The preview iframe and the published embed frame allow pointer lock (never same-origin or top navigation in the preview frame).

**Who sees it:** hosted builders of 3D apps (pages under the cap, three.js from `/vendor/`); anyone hitting a Nexus Auto 403; demo workspaces whose builds failed; visitors using first-person apps in the preview or embed.

**Why:** three bugs from the hosted 3D academy test on 20 Dec 2026. Boundary tests: `sandbox/test/contract.test.mjs` (hosted-shaped build under 300 KB loads the pinned runtime file with SRI), `runtime/test.cjs` (pinned file served immutable with matching hash), `src/builder/tests.rs` (403 retry bound and plain message), `web/tests/framePolicy.test.ts` (preview and embed frames allow pointer lock), `operator/verify-builds.cjs` (demo generation refunded when a build produced nothing).

## 2026-12-20: growth follow-ups: self-host footer by licence, trusted proxy for /api/try (branch fix/growth-followups)

**Before:** on a self-hosted server the "Made with Untl" footer always showed, including on a commercial license. On the hosted service a workspace that upgraded to a paid plan kept the footer on apps it had already published until it republished them. On a local or self-hosted server `POST /api/try` took the visitor's address from the `x-forwarded-for` or `x-real-ip` header, so any visitor could change the rate-limit key with a header.

**After:** on self-host the footer shows only while the server runs the free evaluation license (`licensing/evaluation.license`); a commercial license hides it. Hosted behaviour is unchanged: Pilot and billing off keep it, paid plans drop it. When a hosted plan changes, the operator pushes the new footer flag to every live app of the workspace, so an upgrade removes the footer from already-published apps at once; a release also carries the flag. `/api/try` keys the per-address limit on the socket peer address by default; `x-forwarded-for` is read only when the peer is in `UNTL_TRUSTED_PROXIES` (a comma-separated CIDR list), taking the right-most hop that is not itself a trusted proxy. `x-real-ip` is no longer read.

**Who sees it:** self-hosted customers on a commercial license (no footer); hosted owners who upgrade (footer removed on live apps); visitors to `/api/try` behind a reverse proxy (set `UNTL_TRUSTED_PROXIES` to the proxy's CIDR or every preview shares the proxy's limit).

**Why:** two follow-ups from the growth-loops security review. Boundary tests: `src/license.rs` (evaluation license recognised, company license not), `src/brand.rs` (licence to footer flag), `src/demo.rs` (a faked header from an untrusted peer keeps the limit key; a trusted proxy reads from the right), runtime `test.cjs` (a plan upgrade removes the footer from an already-published app).

## 2026-12-20: vetted packages and outside API actions (branch feat/package-gate)

**Before:** the build sandbox had a fixed kit and no internet, so the builder could not use any npm package outside it and apps could not call an outside HTTPS API.

**After:** the builder can ask for an npm package with `add_package`; the server gates it (age, downloads, typosquat, no install scripts, permissive licence, advisories, tarball sha512, size caps) and pins it in the project lockfile; the sandbox links approved packages from a content-addressed cache offline. Approved packages and heavy kit libraries such as three.js are served as immutable content-addressed vendor files (`/vendor/<name>@<version>-<sha256>.js`, Subresource Integrity), never inlined into the page; page caps are unchanged. An API card asks for an outside API's base URL and secret, creates a sealed HTTP connector and the builder declares a named HTTP action (`functions` with `http`). Existing kit-only apps build exactly as before; no existing route changes its answer.

**Who sees it:** app builders; existing apps and kit-only builds are unchanged.

**Hosted (same branch, review pass):** where apps are published to the hosted guest runtime, these abilities are off until wired, so no hosted build fails on them: `add_package` is not offered with the sandbox Lambda; three.js and Scene3D are offered only when the sandbox image says it has them (`UNTL_SANDBOX_KIT=three`); vendor files are never split out (three.js stays inline, under the 345 KB app limit); the API card is not shown and launching or releasing an app with an `http` function is refused with one plain sentence. An HTTP action that changes something outside (any method but GET) is not open to anonymous link visitors unless the app names `guest` in `who`. The gate also refuses tarballs that bundle their own `node_modules` or list `bundleDependencies`, never writes an unpacked file past the size cap, and checks dependency names with the sandbox's rule.

**Why:** brief "Untl: let the builder add npm packages and call outside APIs, safely". Tests: `packages.rs`, `vendor.rs`, `builder/tests.rs`, `hands_tests.rs`, `sandbox/test/contract.test.mjs`.

## 2026-12-20: growth loops: Made with Untl footer, keep-running prompt, free members, build before signup (branch feat/growth-loops)

**Before:** end-user pages carried no Untl link on the free plan, and the "Powered by Untl" toggle was the only footer
control. An owner was not reminded when an app was close to its end or when a Pilot workspace was over its active app
or outside user limits, and plan copy listed a builder count on every tier. Visitors on app.untl.fyi had to create an
account before trying the builder.

**After:** end-user pages (share links, embeds, own-domain pages, sign-in and guest links) carry a small "Made with
Untl" footer link to https://untl.fyi?ref=app when the workspace is on Pilot (free) or the server has billing off.
Paid plans (Design partner, Team, Enterprise) drop the footer; the plan is read by the operator and passed to the Rust
server and the hosted runtime with the deploy. Settings > Brand says the footer shows on the free plan. When an app's
deadline is within 48 hours or its CRM deal reaches a late stage (Contract sent, Decision maker bought in, Negotiation
review), Home and the app's Until popover ask "Keep it running?" with Extend (+7 days, free within plan limits). When
billing is on and the workspace is on Pilot over its active app or outside user limits, a plain line names the plan
that fits; the same line appears in Publish when publishing another app would exceed Pilot limits. With billing off,
only Extend shows. Invite, billing and pricing copy say "Members are always free" and no longer list builder counts.
On app.untl.fyi a visitor can type a prompt and get an anonymous, 24-hour preview workspace (demo: scope, the demo AI
allowance, 3 previews per address per hour and 60 a day globally) that can build drafts and plans but cannot publish
or connect outside sources; signing up in the same browser moves the draft into the new account. On a local or
self-hosted server the same route exists at POST /api/try with the same limits.

**Who sees it:** guests and prospects of free-plan apps (new footer); owners of free-plan apps (Settings > Brand note);
owners of apps near their deadline or with a late-stage deal (keep-running prompt); Pilot workspaces over limits (plan
line, only when billing is on); members invite screens and pricing readers (free members copy); visitors to
app.untl.fyi (try before signup). Self-hosted servers with no plan keep the footer and can turn off /api/try by closing
sign-up.

**Why:** product-led growth brief for 20 Dec 2026 (four loops). Boundary tests: `src/brand.rs` (plan to footer flag),
`src/site.rs` (free link carries the flag), runtime `test.cjs` (flag on link and own-domain pages), `src/demo.rs`
(anonymous builder cannot publish or connect sources, is rate limited, and its draft moves only for the same session),
`src/hosted.rs` (draft adoption between databases), `operator/verify-growth.cjs` (hosted sandbox rules).


## 2026-12-20 Clean pass

- Outside callers can no longer delete contacts used by any company rule through another app.
  Each hosted app applies its rule and contact locks together. Untl retries delivery, attempts every
  live app and tells the owner to save the rule again if any update fails.
- Publishing a project uses its saved page to determine the default row rule even when the submitted
  page omits that rule. HubSpot and Salesforce OAuth handlers check workspace ownership, including
  after the token exchange. The first read seals an older plaintext embed key without rotating it.
- Hosted prospect connections follow the revised app deadline and verified address. Owners may allow
  a JSON link. Like the other network sources, it must resolve to a public address and use TLS.
- Hosted matching allows up to 5,000 groups per table and 256 KiB of match data per app.
  Split groups or reduce bindings if the app exceeds that limit.
- Connected sites share simultaneous TXT lookups and retry empty answers. Later requests verify
  ownership again. Activity labels a simulated read with the View as email.
- Plan edits survive reload in the same browser tab. Actions specify their screen, with the first
  screen as the default for older plans. Purpose, audience and screen descriptions are editable.
  An initial Nexus Auto 403 gets one retry. A repeated denial stops the request.
- Access explains when email sign-in needs an own address. Import lists each named object once.

## 2026-12-20: workspace contact lock, voice sign-in, POC rule fails closed, SSO, write-back, billing (branch y27/secfix-c)

**Before:** the company rule's contact object was locked only in the app whose own rule was the company rule. Another
app of the same workspace bound to that object with write access let a guest, link visitor or signed-in person add
themself as a contact of any company, and the company-rule app then showed them that company's rows. `/api/voice/<token>`
answered the share link of an app that chose sign-in. A bound POC dashboard whose object had no text domain or email
field got no rule, so its link read every row; a later release that bound a table never got the page's default rule.
SSO domain checks ignored a person of the domain who works alone with no members rows. Write-back rules saved with an
empty connection fingerprint (before a connection, or by an older server) skipped the connection check forever. A
Stripe webhook rewrote the whole billing row and reset the spend limit to the plan's maximum.

**After:** a map object that any app of the workspace reads as company-rule contacts is locked for every outside
caller (guest, link, person, embed, prospect) in every app, local and hosted (the deploy and each rule change carry
`lockedContacts`; a rule change re-sends it to every live hosted app of the workspace). Voice refuses a sign-in app's
link with the closed-link 410. A bound POC dashboard with no usable rule field gets a rule that shows link visitors and
outside people no rows; a release that binds a table applies the stored version file's `defaultRule` when the app has
no rule yet. SSO for a domain is refused to a workspace creator outside that domain when anyone of the domain has an
account here. A write-back rule with an empty fingerprint refuses once a connection exists, with the same "save the
rules again" error. Webhooks update only the plan and Stripe fields; the spend limit the owner set stays (the plan
still caps it).

**Who sees it:** workspace guests who wrote contact rows through another app (now 403); owners of write-back rules
saved before 2026-12-20 (save the rules once more); owners who lowered a spend limit and then changed plan (the lower
limit stays).

**Why:** cc4 re-review of y27/all at 579f324 (P1 contact lock, P2 1-5). Boundary tests: `tables.rs`
(lock through every app), runtime `test.cjs` (lock through rule change and deploy), `voice.rs`, `store_tests.rs` (POC
fails closed; release applies default rule), `team_tests.rs` (solo owner domain), `writeback.rs` (empty fingerprint),
`verify-billing.cjs` (webhook keeps a lowered limit).

## 2026-12-20: sign-in imports, starter row rules and the demo gate (branch y27/secfix-a)

**Before:** an import whose review chose sign-in was closed to link guests only on a local server. On the hosted
runtime the deploy dropped `requireSignIn` and the row rule, so the share link opened the app, its tables, actions and
live records for anyone, and every row showed until the owner set a rule again. The import's `roles.signIn` (a domain
or an email list) was not applied when the owner connected the app's own domain: any sign-in plan could be chosen.
A POC dashboard bound to a map object had no row rule at launch, so its share link read every customer's rows through
`/api/share/<token>/tables/records`. On a hosted account server, a request sending `Host: demo.untl.fyi` with a
`@demo.invalid` sign-up got the demo seed and story.

**After:** the deploy carries `requireSignIn` and the row rule; the runtime answers every share route of such an app
(open, page, status, save, action, tables, functions, live records, steps, voice) with the closed-link 410, and the
Rust share routes refuse before any call to the runtime. The own-domain sign-in plan of an imported app may narrow
the import's choice, never widen it. A launch applies the page's `defaultRule` when its field is in a table bound to a
map object (the POC dashboard picks its domain field, else its email field). The demo seed and story go by the
server's `UNTL_WORKSPACE_SCOPE` (`demo:`); only a server with no scope that the operator does not run still goes by
the demo host name.

**Who sees it:** owners of hosted sign-in imports (their share link now reads as closed; the own domain with sign-in
opens it); owners who launch a bound POC dashboard (link viewers see no rows until they sign in on the own domain).
An app's own sample rows (unbound starters) keep today's link answer.

**Why:** security review of y27/all (P0-1, P1-2, P2 demo gate). Boundary tests: runtime `test.cjs` (sign-in app
refuses every share route), `import_tests.rs` (hosted import refuses before the runtime; own-domain sign-in keeps the
import's people), `store_tests.rs` (bound POC link reads no other prospect's rows), `demo.rs` (account scope ignores a
demo Host header).

## 2026-12-20: Postgres always uses TLS off this machine (branch y27/drivers)

**Before:** a Postgres connection string that named `sslmode=disable` or `sslmode=prefer` was honored for any host,
so the password and the rows could cross the network in plain text (with `prefer`, whenever the server or a network
path refused TLS).

**After:** for every host that is not `localhost` or a loopback address, Untl uses `sslmode=require` whatever the
string says. The certificate chain and the host name are still checked (rustls, system roots). A database on the
same machine as a local server keeps the sslmode it names.

**Who sees it:** an owner whose saved Postgres connection named `sslmode=disable` or `prefer` for a remote server
that does not offer TLS. Their app reads now fail with the plain "Could not connect to the database" message. Fix:
turn on TLS on that server (every managed Postgres offers it).

**Why:** the brief for the database drivers requires TLS for every non-private host. The boundary test in
`src/connectors.rs` (`sslmode=disable` and `prefer` on `db.example.com` must give `Require`) fails on the old code.
