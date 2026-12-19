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

## Where roles are off

- **Hosted (`UNTL_WORKSPACE_SCOPE` set):** each hosted account is its own
  SQLite database. The operator maps a session to one scope with the record
  `sid:<hash(session)> -> scope`, where `scope` is `account:<hash(email)>` for
  the account that signed in (`operator/index.js`, `route()`). A member's own
  sign-in therefore lands in their own database, never in the shared one. Until
  the operator can map a member's session to the shared scope (see below), the
  member routes answer 404 `MEMBERS_UNAVAILABLE` and hosted workspaces stay
  single-owner, exactly as before. Billing on hosted is answered by the
  operator for the session's own scope, so only that account's owner reaches it.
- **Demo workspaces:** single-owner. The member routes answer 404.

## Hosted next step (not built)

To share a hosted workspace, the operator needs: an `invite:<hash(token)>`
record pointing at the shared scope (like `link:` for guest links), an accept
route that checks the signed-in scope equals `account:<hash(invited email)>`,
and on accept a new `sid:` record for the member's session pointing at the
shared scope, with the members row written inside the shared database. The
Rust side (members table, policy, `access`) is already the same code.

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
