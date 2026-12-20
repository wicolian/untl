# When Nexus is slow or down

Untl builds apps with Fireworks Nexus Auto (`model: "auto"`). When Nexus Auto
is slow or down, Untl keeps building on a backup model and tells you that it
did. The code is in `src/chain.rs` (breaker and rules), `src/builder/nexus.rs`
(the project builder) and `src/engine.rs` (one-page builder, assistant, steps
and the other single calls).

## The chain

```mermaid
flowchart LR
  call[Model call] --> open{Breaker open?}
  open -- no --> nexus[Nexus Auto]
  open -- yes --> backup
  nexus -- reply --> done[Answer, receipt says Nexus]
  nexus -- timeout, connection error, 429, 5xx --> retry[One retry after a short wait with jitter]
  retry -- reply --> done
  retry -- fails again --> backup[Direct Fireworks model, same key]
  nexus -- other 4xx --> stop[Error shown, no fallback]
  backup -- reply --> fb[Answer, receipt and build chat say backup and why]
  backup -- fails --> busy[Plain busy message]
```

1. **Nexus Auto first.** Every call starts at Nexus Auto unless the breaker is open.
2. **One retry.** A timeout, a connection error, a 429 or a 5xx gets one retry
   after a short wait. The wait has random jitter, so many calls that failed
   together do not all retry at the same moment.
3. **Backup model.** If the retry also fails, the same request goes to a direct
   Fireworks serverless model on the same key (default
   `accounts/fireworks/models/glm-5p3-flash`). Nexus-only hints such as
   `reasoning_effort` are left out of that request.
4. **Breaker.** After 3 failed Nexus calls in a row the breaker opens for 60
   seconds. While it is open, calls skip Nexus and go straight to the backup,
   so a build does not wait for a retry on every turn. When the 60 seconds end,
   one call probes Nexus. A healthy reply closes the breaker. A failed probe
   opens it for another 60 seconds. Only one probe runs at a time.
5. **Hung calls.** In the project builder, Nexus must start its reply within
   20 seconds when a backup is ready. On the single-call paths with a time
   limit, Nexus gets at most 60% of the time left. A call that hangs costs
   seconds, not the whole request.

## What never falls back

- **A request Nexus refuses** (400, 401, 403, 404, 413, 422 and any other 4xx
  except 408 and 429). A bad prompt or refused content would be refused by the
  next provider too. The breaker does not count it. A 403 is retried with the
  same short backoff on every attempt the try bound allows (three without a
  backup, two with one); if it persists, the person sees one plain line
  ("Nexus Auto refused this request. Nothing was changed. Try again in a
  moment.") instead of a provider-key message.
- **A spend or budget limit.** The server's own Nexus allowance
  (`UNTL_PLAN_LIMIT`) and a 402 billing refusal stop the call before or at
  Nexus. The backup never runs to get around a limit someone set on purpose.

## What you see

- **Build chat:** one line per build, for example
  "Nexus Auto did not answer, so accounts/fireworks/models/glm-5p3-flash is
  building this (Nexus error (503))". It comes from the real call; nothing is
  shown when Nexus answered.
- **Receipts** (Studio, Nexus page): the receipt names the model that really
  answered, and a `fallback` line says why the backup was used. Receipts for
  calls Nexus answered do not change.
- **Studio status:** while the breaker is open, the Nexus page shows a short
  line: "Nexus Auto is slow or down. Builds use the backup model until it
  recovers." `GET /api/health` also returns `nexus.state` (`closed` or `open`).

## Settings

| Variable | Default | Effect |
| --- | --- | --- |
| `UNTL_FALLBACK_MODEL` | `accounts/fireworks/models/glm-5p3-flash` | The backup model. Set it to an empty value to turn the fallback off. |

## Limits

- The backup uses the same Fireworks host and key as Nexus Auto. A full
  Fireworks outage or a revoked key stops both; then the build shows the plain
  busy message, as before.
- The workspace owner's own Model key (OpenAI, Anthropic, Gemini, OpenRouter,
  Vercel AI Gateway) is not yet a step in this chain. That key stays in the
  browser and goes to the server only on a call made with it. Using it as a
  backup would mean sending it on every Nexus build, which changes how keys
  are handled, so it waits for an explicit decision. Calls made with an
  owner's key keep their old behaviour: they go to that provider only.
- The breaker lives in one server process. Each server replica learns about
  an outage on its own.
- On the single-call paths in `src/engine.rs` (one-page builder, assistant,
  steps, checks), the receipt shows the backup model's name, but not the reason.
  The project builder shows both.
- **Spend counting.** The spend ceiling counts one AI build per request, even when the request used a retry and the backup model. A Nexus attempt that was cut off may still be billed by the provider, so real spend in an outage can be up to about twice the counted amount.
