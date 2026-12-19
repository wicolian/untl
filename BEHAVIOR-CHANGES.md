# Behavior changes

Changes that alter what an existing user sees or what a stored setting does. Newest first.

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
