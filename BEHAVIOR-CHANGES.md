# Behavior changes

Changes that alter what an existing user sees or what a stored setting does. Newest first.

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
