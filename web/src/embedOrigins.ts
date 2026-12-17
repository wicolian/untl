// Turn a pasted page address into the exact origin an app can allow to frame it.
export const MAX_EMBED_ORIGINS = 5;

export function originFromAddress(raw: string, hosted = true): string {
  const value = raw.trim();
  if (!value) return "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (url.username || url.password) return "";
  if (url.protocol === "https:") {
    const host = url.hostname;
    if (
      !host.includes(".") ||
      !/^[a-z0-9.-]+$/.test(host) ||
      /^[0-9.]+$/.test(host) ||
      host.startsWith(".") ||
      host.endsWith(".") ||
      host.includes("..")
    )
      return "";
    return url.origin;
  }
  if (url.protocol === "http:") {
    if (hosted) return "";
    if ((url.hostname === "localhost" || url.hostname === "127.0.0.1") && url.port)
      return url.origin;
  }
  return "";
}
