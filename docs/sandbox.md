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
| locked | `src/components/ui/**` and `src/lib/untl.ts` are refused. Everything outside `src/` is refused too, which covers `package.json`, `vite.config.ts`, `tsconfig*.json` and `index.html`. New files elsewhere under `src/components/` are fine. |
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
| Either | `import { sandbox } from "./sandbox/client.mjs"`: invokes the Lambda when `UNTL_SANDBOX_FUNCTION` is set, otherwise runs locally. |

## Template

To be filled in with the template file list and the `src/lib/untl.ts` API in the next commit.
