# Untl guest runtime

Build the guest web client first. Run these commands from this directory with Node 22 and Python 3.

```sh
npm ci --ignore-scripts
npm test
npm run package
```

The package contains the Lambda entry point `index.handler`, its SDK and QuickJS dependencies, and the current `../web/dist` under `static/`. Repackage after rebuilding the web client. The archive goes to `/tmp/untl-cloud/runtime.zip`. Lambda requires `UNTL_TABLE` and a table with string partition key `id` and TTL attribute `purgeAt`.

## Offline checks

`npm test` builds and extracts a temporary copy of the deployment package and exercises its handler with in-memory storage and real QuickJS. It needs no AWS account. The tests do not verify DynamoDB expressions, IAM or API Gateway.

`node local.js` takes a JSON event or an array of events on stdin. An array shares a fresh in-memory store for that process. Supply HTTP API v2 events with `version` set to `"2.0"`, a `rawPath` and a `requestContext.http.method`. POST bodies are JSON strings. Control events use `op` and omit `requestContext`. The runner returns Lambda responses in order. The local store is excluded from the Lambda package.

For reducer parity alone, send a single JSON object with `server`, `input`, `state`, `data` and `links`. This shortcut runs only the engine and omits storage and HTTP validation.

```sh
echo '{"server":"","input":{},"state":{},"data":{"rows":[{},{}]},"links":[]}' | node local.js
```

The default reducer returns `{"state":{},"output":{"count":2}}` for this input. The HTTP action also increments the version.

## Operational limits

- The grant lookup stores a token digest and expires at the deadline. Every guest request also checks the active grant and deadline on the app. Close removes the grant and snapshot atomically and retains the last committed state. The owner should recover it before the app record becomes eligible for TTL deletion 30 days after its deadline.
- A save conditions on the active grant, deadline and version. Time is sampled immediately before the database request. A write already in transit can finish across the deadline. The handler checks the time again before returning the result.
- State is limited to 64,000 UTF-8 bytes. The serialized state and snapshot together have a 350,000-byte budget including 512 bytes reserved for metadata. JSON bodies and engine replies are bounded at 132,000 bytes. Nesting is limited to 100 levels.
- Each reducer has a fresh QuickJS runtime with a 16 MiB heap, 320 KiB stack, 300 ms execution deadline and a 3.5 second outer worker timeout. The runtime provides no host bindings or module loader. A grant allows 30 action attempts per fixed 10-second window, in addition to the gateway throttle.
