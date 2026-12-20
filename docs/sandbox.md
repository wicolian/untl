# Build sandbox

The build sandbox turns a set of source files into one self-contained HTML page. The agent loop writes files, asks the sandbox to type-check or build them, reads the diagnostics and tries again. Each call runs in its own Lambda invocation (a Firecracker microVM) on our own AWS account, or in a temporary folder on a developer machine. The model never gets a shell, no package is installed at build time, and nothing needs the network.

The output is one HTML document, the same kind of page the one-shot generator makes today, so launch, guest links, release and versions do not change.

## Contract

This contract is fixed. Lane B (the agent loop) depends on it. Change it only with both lanes.

### Request

```json
{
  "files": { "src/App.tsx": "export default function App() { ... }", "src/components/Board.tsx": "..." },
  "command": "build"
}
```

| Field | Rule |
| --- | --- |
| `files` | Object of path to UTF-8 text. Each file is written over a fresh copy of the template; template files you do not send stay as they are. |
| path | Relative, starts with `src/`, uses `/`, no `..`, `.`, empty segment, backslash or control character, at most 200 characters. Extension one of `.ts .tsx .css .json .svg`. |
| locked | `src/components/ui/**`, `src/kit/**` and `src/lib/untl.ts` are refused. Everything outside `src/` is refused too, which covers `package.json`, `vite.config.ts`, `tsconfig*.json` and `index.html`. New files elsewhere under `src/components/` are fine. |
| size | At most 200 files and 2 MB (2,097,152 bytes) of UTF-8 in all. |
| `command` | `"typecheck"` runs `tsc --noEmit`. `"build"` runs the type check and then, only if it passes, `vite build`. Nothing else. |

### Response

```json
{
  "ok": true,
  "command": "build",
  "exitCode": 0,
  "durationMs": 2140,
  "diagnostics": [],
  "log": "…",
  "html": "<!doctype html>…",
  "bytes": 261843
}
```

| Field | Meaning |
| --- | --- |
| `ok` | `true` when the command passed (and, for `build`, the page was made). |
| `command` | The command that ran, echoed back. |
| `exitCode` | `0` passed, `1` type or build errors, `2` the request was refused before anything ran, `3` the sandbox ran out of time or failed itself. |
| `durationMs` | Wall time inside the sandbox, from receiving the request to the reply. |
| `diagnostics` | `[{ "file", "line", "col", "message" }]`. `file` is the project path such as `src/App.tsx`; `line` and `col` start at 1 (0 when unknown). TypeScript messages start with the code, for example `TS2322: Type 'string' is not assignable to type 'number'.` A refused request gives one diagnostic per refused path, with `line` and `col` 0. |
| `log` | The last 20 KB (20,480 bytes) of the command output, for the agent to read when diagnostics are not enough. |
| `html` | Only on a passing `build`: the whole app as one HTML document, scripts and styles inline, no external URL. |
| `bytes` | Only with `html`: its size in UTF-8 bytes. |
| `error` | Only when `exitCode` is 2 or 3: one plain sentence saying what was wrong with the request or the sandbox. |

A refused request still answers with this shape (never an exception), so the agent can read the reason and fix it.

## How to call it

The same function, `runSandbox(request)` in `sandbox/run.mjs`, runs in both places.

| Where | How |
| --- | --- |
| AWS | Invoke Lambda `untl-sandbox-v1` (us-east-1) synchronously with the request as the payload; the payload returned is the response. Only the hosted Studio role (`untl-studio-v1`) may invoke it. |
| Box, tests, local operator | `import { runSandbox } from "./sandbox/run.mjs"`, or `node sandbox/cli.mjs < request.json` which prints the response JSON. |
| Either | `import { sandbox } from "./sandbox/client.mjs"`: invokes the Lambda when `UNTL_SANDBOX_FUNCTION` is set (needs `@aws-sdk/client-lambda` where it runs), otherwise runs locally. |
| Self-host | Set `UNTL_SANDBOX_URL` on the server to the sandbox service (`node sandbox/server.mjs`, or the Untl image with the `sandbox` role): `POST /build` with the request, the reply is the response. The service runs this same `runSandbox`. See [Self-host](self-host.md). |
| Docker, no AWS | `docker build -t untl-sandbox-v1 sandbox`, `docker run -p 127.0.0.1:9000:8080 --read-only --tmpfs /tmp:exec untl-sandbox-v1`, then POST the request to `http://127.0.0.1:9000/2015-03-31/functions/function/invocations`. Same image as the Lambda. |

The local runner needs `npm ci` once in `sandbox/template` (Node 22.12 or newer).

## Template

`sandbox/template` is Vite 8, React 19, TypeScript 7 (native `tsc`), Tailwind CSS 4 and shadcn/ui (new-york) with lucide-react, plus the packages shadcn components need (cmdk, vaul, react-day-picker, date-fns, input-otp), and three.js (0.187, MIT, with `@types/three`) for 3D scenes. Nothing else is installed, so an import of any other package fails the type check with `TS2307`.

```
index.html               locked
package.json             locked
tsconfig.json            locked (strict, alias @/* = src/*)
vite.config.ts           locked
src/main.tsx             mounts <App/> inside TooltipProvider, with the sonner <Toaster/>
src/App.tsx              replace it: the app starts here
src/index.css            Tailwind, and the shadcn colours mapped onto the Untl theme
src/app.json             optional: {"title": "..."} becomes the page <title>
src/lib/utils.ts         cn()
src/lib/untl.ts          locked: typed access to window.untl
src/components/ui/*.tsx  locked: the shadcn/ui set (45 components, new-york, neutral)
src/kit/**               locked: the Untl design kit (layout, states, SVG charts, stat card, Scene3D on three.js) and Hairline UI blocks
src/components/*.tsx     the agent's own components
```

The theme follows Untl: every shadcn colour is derived from `--untl-accent`, `--untl-background`, `--untl-surface`, `--untl-text`, `--untl-radius` and `--untl-font`, so the Studio theme panel recolours a built app. A new CSS file that uses `@apply` starts with `@reference "./index.css";` (path relative to the file).

### `src/lib/untl.ts`

Generated apps save through Untl, never in local state or browser storage. Everything below wraps the bridge in `web/src/frameBoot.ts`.

| Need | Use |
| --- | --- |
| Attached data (read only) | `dataset<T>(name)` rows of one dataset, `datasetNames()`, `links()` |
| Shared state, no server action | `const { state, patch, saving, error } = useSharedState<T>()`; `patch({ key: value })` saves those keys and keeps the rest. One write at a time; quick clicks merge into the next write. Call it only from a user action, never on load. Also `readState()`, `patchState()`, `saveState()`. |
| Shared state with a server action | `useSharedState().run(input)` or `runAction(input)`; `hasServerAction()` says which kind the app is. |
| Live records and AI steps (apps launched with steps) | `const { records, ready, available, add, update, run, report, reports, ai } = useRecords<F>()`, or `records.add/update/run/report/onChange/all`. `recordsAvailable()` is false when the app has no steps. |
| Assistant | `canAsk()`, `ask(question)`, then `applyAction(action)` only from the person's Apply click. |
| Voice | `canListen()`, `listen()` |

Types: `Row`, `Link`, `UntlRecord<F>`, `AiResult`, `StepReport`, `AiAllowance`, `AssistAction`, `UntlBridge`.

## The page it returns

The frame that shows an app allows inline code only (no `src=`, no network, no `eval`, no `blob:`). A Vite build of even the small template is about 350 KB, more than Untl launches for one app. So the sandbox packs the build: the script and the styles travel gzipped and base64-encoded in two `<script type="application/gzip;base64">` data blocks, and a short inline loader unpacks them with the browser's `DecompressionStream` and adds them back as an inline `<style>` and module `<script>`. It stays readable where Untl reads the page: the `<title>`, the theme variables, and an `<!-- uses untl.records -->` comment when the app uses live records (`src/cloud.rs` looks for those words).

| Page | Vite single file | Packed (`bytes`) |
| --- | --- | --- |
| Template counter | 354,197 | 135,905 |
| Six-file app (dialog, select, tabs, table, dropdown, checkbox, switch, tooltip, progress, sonner) | 501,570 | 193,628 |
| 3D campus scene (`Scene3D`: lights, shadows, orbit and walk controls, procedural meshes) | 978,040 | 330,333 |
| Smallest 3D scene (`Scene3D`, two meshes) | 966,827 | 325,465 |

Untl launches a page up to 300 KB (`generator::MAX_PAGE_BYTES`; 160 KB before this sandbox), and the page, its action and its data share the 345 KB launch budget. A runtime page item holds the page plus its data snapshot, under 350 KB, so no DynamoDB item comes near 400 KB and page code stays in DynamoDB.

Three.js is big: three alone adds about 172 KB to the packed page, and the kit's `Scene3D` with controls brings a minimal 3D app to about 325 KB. That is over the current 300 KB page limit, so a 3D app fails the builder's size check until `MAX_PAGE_BYTES` is raised (340 KB would fit a 330 KB scene under the 345 KB launch budget only with very little action and data). React Three Fiber and drei pack a small scene to about 470 KB, over the 345 KB budget, so they are not installed.

## Speed (live Lambda, 3008 MB, arm64)

The type check and the bundler run side by side; the bundle is kept only when the type check passes.

| Call | Sandbox time | Wall time at the caller |
| --- | --- | --- |
| `typecheck`, six-file app, warm | 0.85 to 0.91 s | 1.1 to 1.2 s |
| `build`, template, warm | 2.1 to 2.2 s | 2.3 to 2.7 s |
| `build`, six-file app, warm | 2.2 to 2.3 s | 2.4 to 2.7 s |
| `build`, six-file app, cold (new microVM, 0.27 s init) | 2.8 s | 4.7 to 4.8 s |
| First call after a new image | 2.0 to 7.5 s | 3.3 to 9.3 s |

3008 MB is the most this account allows a Lambda function; more memory would add CPU and shorten both steps.

## Safety

- The model's code is parsed and bundled, never run, in the sandbox. It runs only in the guest's browser frame, as today.
- A request may write only under `src/`, not the locked files, with the listed file types and size limits.
- The build reads only `src/` and the installed packages: a Vite plugin refuses any other file (for example `import x from "/proc/self/environ?raw"`), and CSS may not use `@plugin` or `@config` (they would run code) or `@import`, `@reference` or `@source` a path outside `src/`.
- `tsc` and `vite` run with a small fixed environment (no AWS credentials), no shell, and a deadline inside the Lambda timeout. The Lambda role can write CloudWatch logs and nothing else, and only the hosted Studio role may invoke the function. The handler logs the command, outcome, time and size, never file content or paths.

## Project files

The file tree is the source of truth for a built app. Every stored version keeps its files under `src/`; the single page is only the build output the runtime serves. Each save also writes two files Untl makes, which start with a "Made by Untl" line and are replaced on the next save:

- `src/data/bindings.ts`: a `dataset(...)` reader for each map object the code reads, and a typed row, `read<Table>` and `use<Table>` for each app table in `src/untl.json`.
- `src/actions.ts`: a typed wrapper for each server function (`call`) and record action (`act`) in `src/untl.json`.

| Route | Who | What |
| --- | --- | --- |
| `GET /api/projects/{id}/files/{n}` | any member | The version's files, which ones Untl made, the locked template files, and `canEdit`. A page-only version answers `kind: "page"`. |
| `POST /api/projects/{id}/files` | owner, builder | `{files, message, save}`: checks the paths, builds in the sandbox, and stores a new version when `save` is true. A failed build answers `diagnostics` as `file`, `line`, `col`, `message`. |
| `POST /api/projects/{id}/files/import` | owner, builder | A zip of a project (any folder that holds `src/App.tsx`). Files equal to the template are skipped; a changed locked file is refused. |
| `GET /api/projects/{id}/files/{n}/zip` | any member | The whole Vite project with `untl.json` and a README. `npm ci && npm run build` builds it. |
| `GET /api/projects/{id}/files/{n}/manifest` | any member | The version as `untl.json` (see [manifest.md](manifest.md)). |

The same path rules as a sandbox request apply before any build. Viewers read and download only. Another workspace gets 404.
