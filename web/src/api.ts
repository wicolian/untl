export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code = "",
  ) {
    super(message);
  }
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const options =
    body === undefined
      ? {}
      : {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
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
