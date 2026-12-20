# Push an app to GitHub

An app's Code tab and the app page More menu link a project to a GitHub repository and keep the two in sync through the workspace's existing GitHub App installation. Tokens stay on the server; the page sees only the repository name, link and last sync time.

## What it does

- **Connect GitHub** uses the same install flow as Connections (`POST /api/connections/github/install`).
- **Create repository** (`POST /api/projects/{id}/github/repo`) makes a private repository by default on the connected account or organization, then pushes the same files as the zip export (`src/`, the project files, `src/untl.json`, the `untl.json` manifest and `README.md`) as the first commit.
- **Sync** pushes every saved version as a commit whose message is the version note (`POST /api/projects/{id}/github/sync` for a manual sync). Deleted `src/` files are deleted on GitHub too.
- **Pull from GitHub** (`POST /api/projects/{id}/github/pull`) imports the newest commit back as a new version through the same zip import rules: paths outside `src/` are ignored and changed locked kit files (`src/lib/untl.ts`, `src/components/ui/`, `src/kit/`) are refused before any build.

## GitHub App permissions

The app needs these repository permissions:

- **Contents: read and write** to push commits and read files.
- **Repository administration: read and write** to create repositories.

Without Repository administration, creation on a personal account or organization is refused with the plain permission message, and the dialog offers to push to an existing empty repository the app can see instead. Only repositories the installation can see are listed or accepted.

## Routes and roles

All routes live under `/api/projects/{id}/github` and follow the workspace role policy: viewers may read the status (repository link and last sync time), owners and builders may create, sync and pull. Another workspace gets 404 for every route.
