// The workspace brand on pages end users see (an embed, an app's own domain
// and its sign-in, a shared link). The server writes the colours, radius and
// font as CSS variables and the rest as one escaped meta tag; this reads the
// tag. Nothing here ever turns a brand value into CSS or markup.
export type PageBrand = {
  name: string;
  logo: string | null;
  mode: "light" | "dark" | "auto";
  powered: boolean;
};

const SAFE_LOGO = /^(https:\/\/[^\s"'<>\\]+|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2})$/;

export function readBrand(text: string | null | undefined): PageBrand | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.name !== "string" || !v.name.trim()) return null;
  const mode = v.mode === "dark" || v.mode === "auto" ? v.mode : "light";
  const logo =
    typeof v.logo === "string" && SAFE_LOGO.test(v.logo) ? v.logo : null;
  return {
    name: v.name.slice(0, 60),
    logo,
    mode,
    powered: v.powered !== false,
  };
}
