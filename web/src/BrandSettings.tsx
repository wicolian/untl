import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/ui/Select";
import { Upload, Check } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api } from "./api";
import { optional } from "./optional";
import { BrandMark, PoweredBy, type PageBrand } from "./brand";
import "./brandSettings.css";

// Settings > Brand. The workspace's name, logo, colour, corners, font and
// light or dark choice for every page its end users see: embedded apps, an
// app's own domain and its sign-in, and shared links. The server checks
// every value again; this form only helps the owner pick good ones.

type Mode = "light" | "dark" | "auto";
type Font = "geist" | "system" | "rounded" | "serif" | "mono";
export type Brand = {
  name: string;
  logo: string | null;
  accent: string;
  radius: number;
  font: Font;
  mode: Mode;
  powered: boolean;
};

export const FONTS: { id: Font; label: string; stack: string }[] = [
  {
    id: "geist",
    label: "Geist",
    stack: "Geist, ui-sans-serif, system-ui, sans-serif",
  },
  {
    id: "system",
    label: "System",
    stack:
      'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  },
  {
    id: "rounded",
    label: "Rounded",
    stack: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
  },
  {
    id: "serif",
    label: "Serif",
    stack: 'ui-serif, Georgia, "Times New Roman", serif',
  },
  {
    id: "mono",
    label: "Mono",
    stack: 'Mono, ui-monospace, "SFMono-Regular", monospace',
  },
];
const RADII = [0, 4, 8, 12, 20];
const LOGO_BYTES = 48 * 1024;
const HEX = /^#[0-9a-f]{6}$/i;
const INK = "#12151b";

function channel(v: number) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string) {
  const p = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return (
    0.2126 * channel(p(1)) + 0.7152 * channel(p(3)) + 0.0722 * channel(p(5))
  );
}
export function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Text on a filled accent button: white, ink or black, whichever passes. */
export function onAccent(accent: string) {
  const white = contrast(accent, "#ffffff");
  if (white >= 4.5) return "#ffffff";
  if (contrast(accent, INK) >= 4.5) return INK;
  return white >= contrast(accent, "#000000") ? "#ffffff" : "#000000";
}

const blank: Brand = {
  name: "",
  logo: null,
  accent: "#254fff",
  radius: 12,
  font: "geist",
  mode: "light",
  powered: true,
};

export function BrandSettings() {
  const [signIn, showSignIn] = useState(false);
  const [saved, setSaved] = useState<Brand | null>(null);
  const [draft, setDraft] = useState<Brand>(blank);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void optional<{ current: { plan: string } }>("/api/billing").then((r) => {
      if (r.state === "ok") setPlan(r.data.current.plan);
      else if (r.state === "missing") setPlan("free");
    });
  }, []);

  useEffect(() => {
    api<{ brand: Brand | null }>("/api/brand")
      .then((r) => {
        setSaved(r.brand);
        if (r.brand) setDraft(r.brand);
      })
      .catch(() => setError("Could not open the brand. Reload to try again."))
      .finally(() => setLoaded(true));
  }, []);

  const set = <K extends keyof Brand>(key: K, value: Brand[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setNote("");
  };
  const accentOk = HEX.test(draft.accent);
  const accent = accentOk ? draft.accent.toLowerCase() : blank.accent;
  const on = onAccent(accent);
  const onWhite = contrast(accent, "#ffffff");
  const changed = JSON.stringify(saved ?? blank) !== JSON.stringify(draft);
  const logoUrl =
    draft.logo && !draft.logo.startsWith("data:") ? draft.logo : "";

  const logoOk = !logoUrl || /^https:\/\/[^\s]+$/i.test(logoUrl);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ brand: Brand }>("/api/brand", {
        ...draft,
        accent,
        logo: draft.logo || null,
      });
      setSaved(r.brand);
      setDraft(r.brand);
      setNote("Saved. New pages and apps you launch use this brand.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError("");
    try {
      await api("/api/brand", { clear: true });
      setSaved(null);
      setDraft(blank);
      setNote("Removed. End users see Untl again.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function upload(f: File | undefined) {
    if (!f) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) {
      setError("Upload a PNG, JPEG or WebP logo.");
      return;
    }
    if (f.size > LOGO_BYTES) {
      setError("Use a logo under 48 KB.");
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setError("Could not read that image. Choose another file.");
    reader.onload = () => {
      setError("");
      set("logo", String(reader.result));
    };
    reader.readAsDataURL(f);
  }

  const preview = useMemo<PageBrand>(
    () => ({
      name: draft.name.trim() || "Your company",
      logo: logoOk ? draft.logo : null,
      mode: draft.mode,
      powered: draft.powered,
    }),
    [draft.name, draft.logo, draft.mode, draft.powered, logoOk],
  );
  const previewMode =
    draft.mode === "auto"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : draft.mode;
  const vars = {
    "--accent": accent,
    "--btn": accent,
    "--on": on,
    "--focus": accent,
    "--radius": `${draft.radius}px`,
    fontFamily: FONTS.find((f) => f.id === draft.font)?.stack,
  } as CSSProperties;

  return (
    <section id="settings-brand" className="settings-section">
      <h2>Brand</h2>
      <p className="settings-lede">
        How embedded apps, apps on your own domain and their sign-in page look
        to your customers.
      </p>
      {!loaded ? (
        <p className="settings-note">Opening brand…</p>
      ) : (
        <div className="brand-settings">
          <form
            className="brand-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset>
              <legend>Identity</legend>
              <div className="brand-field">
                <Label htmlFor="brand-name">Display name</Label>
                <Input
                  id="brand-name"
                  value={draft.name}
                  required
                  maxLength={60}
                  placeholder="Acme"
                  onChange={(e) => set("name", e.target.value)}
                />
              </div>
              <div className="brand-field">
                <Label htmlFor="brand-logo">Logo</Label>
                <div className="brand-row">
                  <Input
                    id="brand-logo"
                    type="url"
                    aria-invalid={!logoOk}
                    inputMode="url"
                    placeholder={
                      draft.logo?.startsWith("data:")
                        ? "Uploaded image"
                        : "https://acme.com/logo.png"
                    }
                    value={logoUrl}
                    onChange={(e) => set("logo", e.target.value || null)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => file.current?.click()}
                  >
                    <Upload size={15} /> Upload
                  </Button>
                  {draft.logo && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => set("logo", null)}
                    >
                      Clear
                    </Button>
                  )}
                  <input
                    ref={file}
                    type="file"
                    hidden
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      upload(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </div>
                <p className={"brand-hint" + (logoOk ? "" : " is-error")}>
                  {logoOk
                    ? "Use an HTTPS link or upload a PNG, JPEG or WebP under 48 KB."
                    : "Use a link that starts with https://"}
                </p>
              </div>
            </fieldset>
            <fieldset>
              <legend>App style</legend>
              <div className="brand-field">
                <Label htmlFor="brand-accent">Accent colour</Label>
                <div className="brand-row">
                  <input
                    type="color"
                    className="brand-swatch"
                    aria-label="Pick accent colour"
                    value={accent}
                    onChange={(e) => set("accent", e.target.value)}
                  />
                  <Input
                    className="brand-hex"
                    id="brand-accent"
                    value={draft.accent}
                    maxLength={7}
                    aria-invalid={!accentOk}
                    onChange={(e) => set("accent", e.target.value.trim())}
                  />
                  {[blank.accent, "#08765d", "#a0441b", "#713ab0", INK].map(
                    (colour) => (
                      <button
                        key={colour}
                        type="button"
                        className="brand-preset"
                        style={{
                          backgroundColor: colour,
                          color: onAccent(colour),
                        }}
                        aria-pressed={accentOk && accent === colour}
                        aria-label={"Use " + colour}
                        onClick={() => set("accent", colour)}
                      >
                        {accentOk && accent === colour && <Check size={14} />}
                      </button>
                    ),
                  )}
                </div>
                <p
                  className={"brand-hint" + (onWhite < 3 ? " is-warn" : "")}
                  role="status"
                >
                  {!accentOk
                    ? "Use six hex digits, like #2457ff."
                    : onWhite < 3
                      ? `Buttons use ${on === "#ffffff" ? "white" : "dark"} text. As text on white this colour is hard to read (${onWhite.toFixed(1)}:1); pick a darker shade for links.`
                      : `Buttons use ${on === "#ffffff" ? "white" : "dark"} text (${contrast(accent, on).toFixed(1)}:1).`}
                </p>
              </div>
              <div className="brand-field">
                <Label id="brand-radius">Corners</Label>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby="brand-radius"
                  value={String(draft.radius)}
                  onValueChange={(v) => v && set("radius", Number(v))}
                >
                  {RADII.map((r) => (
                    <ToggleGroupItem
                      key={r}
                      value={String(r)}
                      aria-label={`${r} pixels`}
                    >
                      {r === 0 ? "Square" : `${r}px`}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              <div className="brand-pair">
                <div className="brand-field">
                  <Label htmlFor="brand-font">Font</Label>
                  <Select
                    id="brand-font"
                    value={draft.font}
                    onValueChange={(v) => set("font", v as Font)}
                  >
                    {FONTS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="brand-field">
                  <Label id="brand-mode">Appearance</Label>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    aria-labelledby="brand-mode"
                    value={draft.mode}
                    onValueChange={(v) => v && set("mode", v as Mode)}
                  >
                    <ToggleGroupItem value="light">Light</ToggleGroupItem>
                    <ToggleGroupItem value="dark">Dark</ToggleGroupItem>
                    <ToggleGroupItem value="auto">Device</ToggleGroupItem>
                  </ToggleGroup>
                </div>
              </div>
            </fieldset>
            <fieldset>
              <legend>Footer</legend>
              <div className="brand-switch">
                <Switch
                  id="brand-powered"
                  checked={draft.powered}
                  onCheckedChange={(v) => set("powered", v)}
                />
                <Label htmlFor="brand-powered">Show “Powered by Untl”</Label>
              </div>
              {plan === "free" ? (
                <p className="brand-hint">
                  Made with Untl shows on your apps on the free Pilot plan. A
                  paid plan removes it.
                </p>
              ) : plan ? (
                <p className="brand-hint">
                  Your plan removes the Made with Untl footer from your apps.
                </p>
              ) : null}
            </fieldset>
            {error && (
              <p className="brand-hint is-error" role="alert">
                {error}
              </p>
            )}
            {note && (
              <p className="brand-hint" role="status">
                {note}
              </p>
            )}
            <div className="brand-actions">
              <Button
                type="submit"
                disabled={
                  busy || !changed || !draft.name.trim() || !accentOk || !logoOk
                }
              >
                {busy ? "Saving…" : "Save brand"}
              </Button>
              {saved && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void remove()}
                >
                  Remove brand
                </Button>
              )}
            </div>
          </form>
          <aside className="brand-sample" aria-label="Live preview">
            <div className="brand-sample-head">
              <h3>Live preview</h3>
              <div
                role="group"
                aria-label="Preview page"
                className="view-switch"
              >
                <button
                  aria-pressed={!signIn}
                  onClick={() => showSignIn(false)}
                >
                  App
                </button>
                <button aria-pressed={signIn} onClick={() => showSignIn(true)}>
                  Sign in
                </button>
              </div>
            </div>
            <div className="brand-preview" data-mode={previewMode} style={vars}>
              <div className="brand-preview-card">
                <div className="brand-preview-head">
                  <BrandMark brand={preview} size={28} />
                </div>
                {signIn ? (
                  <>
                    <p className="brand-preview-quiet">Sign in to</p>
                    <h3>Weekly orders</h3>
                    <span className="brand-preview-input">you@example.com</span>
                    <span className="brand-preview-button">
                      Email me a code
                    </span>
                  </>
                ) : (
                  <>
                    <h3>Weekly orders</h3>
                    <p className="brand-preview-quiet">Orders by store</p>
                    <div className="brand-preview-rows">
                      {[
                        ["North", 128],
                        ["South", 96],
                        ["West", 64],
                      ].map(([store, count]) => (
                        <div key={store}>
                          <span>{store}</span>
                          <span
                            className="brand-bar"
                            style={{ width: (Number(count) / 128) * 100 + "%" }}
                          />
                          <strong>{count}</strong>
                        </div>
                      ))}
                    </div>
                    <span className="brand-preview-button">View orders</span>
                  </>
                )}
                <PoweredBy brand={preview} />
              </div>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
