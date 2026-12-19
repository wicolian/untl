# Workspace roles

A Studio workspace belongs to the account that created it. Other accounts join
it by a one-time invite link and get one role: owner, builder or viewer. End
users of published apps are not members: they use apps by link, assigned
access or own-domain sign-in, and never see Studio.

## The matrix

| Action | Owner | Builder | Viewer | End user |
|---|---|---|---|---|
| Open Studio: apps, map, results, reports (read) | yes | yes | yes | no |
| Search closed results | yes | yes | yes | no |
| Create, edit, publish, close apps; builds and drafts | yes | yes | no | no |
| Connect lists and connections; link on the map | yes | yes | no | no |
| Templates, skills, plans, stand-ins, evidence | yes | yes | no | no |
| Save and open gallery templates; publish, unpublish or remove a template | save and open: yes; publish: yes | save and open: yes; publish: no | no | no |
| Delete an app | yes | no | no | no |
| Own domain for an app (`/api/apps/{id}/domain`) | yes | no | no | no |
| Shared objects: turn the map store on, bind or cap objects | yes | no | no | no |
| Members: invite, change role, remove, cancel invite | yes | no | no | no |
| Billing (`/api/billing/*`) | yes | no | no | no |
| Agent and product tokens, retention, Slack pairing, GitHub install | yes | no | no | no |
| See the member list | yes | yes | yes | no |
| Leave a workspace | yes (not the creator) | yes | yes | no |
| Use a published app (link, assigned access, own-domain sign-in) | yes | yes | yes | yes |

Rules that always hold:

- The person who created the workspace is always an owner. They cannot be
  removed or demoted, so a workspace never loses its last owner.
- A removed member loses the shared workspace on their next request. Their
  session goes back to their own workspace.
- An invite link works once, for 7 days, and only for a signed-in account with
  the invited email. A new invite for the same email replaces the old link.
- A server with closed sign-up (`UNTL_SIGNUP=first` or `closed`) still lets an
  invited email create its account while the invite is open.
- A member signs in to the workspace they joined last; an account with no
  membership signs in to its own, as before.
- A member of workspace A can switch only to workspaces they belong to. Any
  other workspace id is a 404.

## How it is enforced

- `src/members.rs` `access()` resolves every session to (user, workspace,
  role). `api::owner()` returns that workspace, so every existing route reads
  and writes the shared workspace data with no change of its own.
- `api::guard` calls `members::check()` for every `/api/` request with a
  session. Owners pass. For builders and viewers, `members::permitted()` is the
  one route policy: reads pass (except token lists and the GitHub callback),
  builder writes pass only for the listed builder areas, and every route the
  policy does not list is refused with 403 `ROLE_FORBIDDEN`.
- Owner-only member routes also check the role in the handler.
- Routes that use their own token instead of the session (guest links, shared
  apps, own-domain sites, webhooks, agent bearer tokens) are not changed.

## Hosted sharing

Each hosted account is its own SQLite database, loaded and saved by the
operator (`operator/index.js`, helpers in `operator/members.js`). Sharing a
hosted workspace works through operator records, never by opening a second
database:

| Record | Points at | Written when |
|---|---|---|
| `invite:<hash(token)>` | shared scope, invited email, expiry | the owner invites |
| `sid:<hash(session)>` | shared scope, member flag, role | the member accepts or switches |
| `mem:<scope>:<hash(email)>` | role, name, the member's session ids | accept, role change |
| `memberof:<own scope>` | the shared scopes the account belongs to | accept, removal |

- **Invite.** The owner invites in the shared database as on self-host. The
  operator stores the `invite:` record and emails the link through the same SES
  path as the sign-in code (subject and sender use the workspace brand). Mail is
  limited to 20 invites per workspace per day; the copy-link fallback always
  stays. Without `UNTL_INVITE_FROM` (or `UNTL_SITE_FROM`) no mail is sent and the
  owner copies the link.
- **Accept.** The person signs in to their own account first. The operator
  accepts only when their own scope is `account:<hash(invited email)>`, deletes
  the `invite:` record (single use), and passes the verified email to the Rust
  binary as `member`. Rust then treats it as the `HostedMember` request
  extension, which only the operator input can set. A wrong email is 403, a
  used or expired invite is 410.
- **Session.** In the shared database the member is a guest row (no password)
  with a session row for their own session cookie. The `sid:` record maps that
  session to the shared scope, so the member reaches that one database and
  nothing else. `members::check` enforces their role there, the same code as
  self-host. A guest row with no membership resolves to signed out.
- **Remove.** Removing a member or changing a role returns a `roster` to the
  operator, which deletes or rewrites every `sid:` record of that member at once.
  Their next request lands in their own workspace.
- **Switch.** `GET /api/workspaces` lists the own workspace (`id: "own"`) and the
  shared scopes from `memberof:`. Switching to a shared scope maps the session
  again after Rust confirms the membership (`POST /api/workspaces/attach`).
- **Billing** is always the session's own account. A member session in a shared
  scope gets 403 `ROLE_FORBIDDEN` on `/api/billing/*`.
- **Demo workspaces** stay single-owner. The member routes answer 404.

The operator needs `ses:SendEmail` and a sender address for invite mail; both
are infrastructure settings, not code.

## Your own name

`GET /api/state` and sign-in return `user` (the signed-in person's own name and
email), `role` and `workspace` (`{id, name, shared}`). The sidebar and the
Account section show the member and whose workspace they work in, never the
owner as if it were them. A viewer starts on Apps, does not see New app, and
Publish is off with the reason on hover. In Settings, Connections, Brand, Model
keys, Slack, Stand-ins and Workflows show one read-only line for a viewer.
Billing shows for owners only. The server refuses these writes either way; the
screens only stop people from meeting a refusal.

## Audit log

Every workspace keeps an audit log for 366 days: invites, joins, role changes,
removals, cancelled invites, sign-ins (password or SSO) and SSO setting
changes. The owner downloads it from Settings > Members as CSV or JSON for a
date range of up to 400 days (`POST /api/members/audit {from, to}`, times in
milliseconds). CSV cells that start with `=`, `+`, `-` or `@` get a leading
quote so a spreadsheet does not run them. Other roles get 403.

## Single sign-on

See [sso.md](sso.md).

## API

| Route | Who | What |
|---|---|---|
| `GET /api/members` | any member | Workspace, your role, members; open invites for owners |
| `POST /api/members/invite` `{email, role}` | owner | Returns the one-time `link` (shown once) |
| `POST /api/members/invites/revoke` `{email}` | owner | Cancels an open invite |
| `POST /api/members/role` `{user, role}` | owner | Changes a member's role |
| `POST /api/members/remove` `{user}` | owner, or the member themself | Removes a member |
| `GET /api/invites/{token}` | anyone with the link | Workspace name, email, role |
| `POST /api/invites/{token}/accept` | signed in with the invited email | Joins and switches to the workspace |
| `GET /api/workspaces` | signed in | Own workspace and the ones you belong to |
| `POST /api/workspaces/switch` `{workspace}` | signed in | Act on another workspace you belong to |
| `POST /api/workspaces/attach` | hosted operator only | Maps a member session to a shared workspace |
| `POST /api/members/audit` `{from, to}` | owner | Audit events as JSON and CSV |
| `GET/POST /api/sso`, `POST /api/sso/remove` | owner, self-host | SSO settings |
| `POST /api/sso/start` `{email}`, `GET /api/sso/callback` | anyone | SSO sign-in |
