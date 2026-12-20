// The hosted operator knows the actual expiry, including after a reload.
let demoExpiry: number | undefined;
export const demoEnd = () => demoExpiry;

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code = "",
  ) {
    super(
      /UNTL_CONNECTORS_KEY|operator has not set the encryption key/i.test(message)
        ? "Connections are unavailable right now. Import a file or try again later."
        : /AI (generation|building) is (disabled|turned off) on this server/i.test(message)
          ? "AI building is unavailable right now. Start with a template or try again later."
          : message,
    );
  }
}
// The short session an embed token exchanges for (docs/embed-auth.md). It is
// sent only on share-link calls, never on owner routes.
let embedSession = "";
export function setEmbedSession(value: string) {
  embedSession = value;
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (embedSession && path.startsWith("/api/share/"))
    headers.Authorization = "Bearer " + embedSession;
  const options =
    body === undefined
      ? Object.keys(headers).length
        ? { headers }
        : {}
      : {
          method: "POST",
          body: JSON.stringify(body),
          headers,
        };
  let response: Response;
  try {
    response = await fetch(path, {
      ...options,
      cache: "no-store",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
    });
    const expires = Number(response.headers.get("x-untl-demo-expiry"));
    if (response.ok && ["/api/state", "/api/signup", "/api/login", "/api/demo", "/api/try", "/api/logout"].includes(path)) {
      demoExpiry = expires > 0 ? expires : undefined;
    }
  } catch {
    throw new ApiError("Connection lost. Check your network and try again.", 0);
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload)
    throw new ApiError(
      payload?.error || "Could not load this page. Please try again.",
      response.status,
      typeof payload?.code === "string" ? payload.code : "",
    );
  return payload as T;
}
