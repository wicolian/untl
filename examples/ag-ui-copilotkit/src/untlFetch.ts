// HttpAgent expects an SSE response from POST /api/agui/run, which a local
// Untl server sends. Hosted (app.untl.fyi) answers JSON with a run id because
// API Gateway HTTP APIs do not stream; the same events are then read from
// GET /api/agui/runs/{id}/events?after=N. This fetch wrapper turns the cursor
// pages into the same SSE stream so HttpAgent needs no special mode.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function untlFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  const kind = response.headers.get("content-type") || "";
  if (!kind.includes("application/json")) return response;

  const body = await response.clone().json().catch(() => null);
  if (!response.ok || !body?.eventsUrl) return response;

  const base = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const eventsUrl = new URL(body.eventsUrl as string, base);
  const encoder = new TextEncoder();
  const pageUrl = new URL(eventsUrl);
  const pollHeaders = new Headers(init?.headers);
  pollHeaders.set("Accept", "application/json");
  pollHeaders.delete("Content-Type");
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let after = Number(body.cursor || 0);
      try {
        for (;;) {
          pageUrl.searchParams.set("after", String(after));
          const page = await fetch(pageUrl, {
            headers: pollHeaders,
            credentials: init?.credentials ?? "same-origin",
            signal: init?.signal ?? undefined,
          });
          if (!page.ok) throw new Error(`events cursor failed (${page.status})`);
          const data = await page.json();
          for (const event of data.events || []) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          }
          after = Number(data.next ?? after);
          if (data.done) break;
          await sleep(500);
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}
