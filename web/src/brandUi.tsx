import { useMemo, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/ui/Select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Textarea } from "@/components/ui/textarea";
import { Check, Upload } from "lucide-react";
import { BrandMark, PoweredBy, type PageBrand } from "./brand";
import "./brandSettings.css";

// Shared brand types, live preview and the import review step. Settings > Brand
// and the builder chat both use these, so an imported brand looks the same
// wherever it is reviewed before it is applied.

export type Mode = "light" | "dark" | "auto";
export type Font = "geist" | "system" | "rounded" | "serif" | "mono";
export type Brand = {
  name: string;
  logo: string | null;
  accent: string;
  secondary: string | null;
  ink: string | null;
  surface: string | null;
  radius: number;
  font: Font;
  fontNote: string;
  voice: string;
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
    stack: "Mono, ui-monospace, \"SFMono-Regular\", monospace",
  },
];
export const RADII = [0, 4, 8, 12, 20];
export const LOGO_BYTES = 48 * 1024;
export const HEX = /^#[0-9a-f]{6}$/i;
export const INK = "#12151b";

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

export const blankBrand: Brand = {
  name: "",
  logo: null,
  accent: "#254fff",
  secondary: null,
  ink: null,
  surface: null,
  radius: 12,
  font: "geist",
  fontNote: "",
  voice: "",
  mode: "light",
  powered: true,
};

export type ColorHit = { hex: string; count: number; role?: string };
export type LogoCandidate = { url: string; kind: string; source: string };
export type RawExtraction = {
  title: string;
  siteName: string;
  description: string;
  hero: string;
  themeColor: string | null;
  colors: ColorHit[];
  fonts: { name: string; count: number; source: string }[];
  logo: string | null;
  favicon: string | null;
  logoCandidates: LogoCandidate[];
  radiusHint: number | null;
  logoRules: string;
  voiceHints: string;
  textSample: string;
};
export type BrandImportResult = {
  source: { kind: "domain" | "text" | "pdf"; url?: string; filename?: string };
  proposal: Brand;
  raw: RawExtraction;
  notes: string[];
  model: string;
};

/** Fill in fields an older server may not return, and check what we keep. */
export function normalizeBrand(raw: Partial<Brand>): Brand {
  const hex = (v: unknown) =>
    typeof v === "string" && HEX.test(v.trim()) ? v.trim().toLowerCase() : null;
  return {
    name: typeof raw.name === "string" ? raw.name.slice(0, 60) : "",
    logo: typeof raw.logo === "string" && raw.logo.trim() ? raw.logo : null,
    accent: hex(raw.accent) ?? blankBrand.accent,
    secondary: hex(raw.secondary),
    ink: hex(raw.ink),
    surface: hex(raw.surface),
    radius:
      typeof raw.radius === "number" && raw.radius >= 0 && raw.radius <= 24
        ? Math.round(raw.radius)
        : blankBrand.radius,
    font: FONTS.some((f) => f.id === raw.font)
      ? (raw.font as Font)
      : "geist",
    fontNote: typeof raw.fontNote === "string" ? raw.fontNote.slice(0, 240) : "",
    voice: typeof raw.voice === "string" ? raw.voice.slice(0, 400) : "",
    mode: raw.mode === "dark" || raw.mode === "auto" ? raw.mode : "light",
    powered: raw.powered !== false,
  };
}

export function BrandPreview({
  draft,
  label = "Live preview",
}: {
  draft: Brand;
  label?: string;
}) {
  const [signIn, showSignIn] = useState(false);
  const accentOk = HEX.test(draft.accent);
  const accent = accentOk ? draft.accent.toLowerCase() : blankBrand.accent;
  const on = onAccent(accent);
  const logoOk =
    !draft.logo ||
    draft.logo.startsWith("data:") ||
    /^https:\/\/[^\s]+$/i.test(draft.logo);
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
    ...(draft.secondary ? { "--brand-secondary": draft.secondary } : {}),
    fontFamily: FONTS.find((f) => f.id === draft.font)?.stack,
  } as CSSProperties;
  return (
    <aside className="brand-sample" aria-label={label}>
      <div className="brand-sample-head">
        <h3>{label}</h3>
        <div role="group" aria-label="Preview page" className="view-switch">
          <button aria-pressed={!signIn} onClick={() => showSignIn(false)}>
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
              <span className="brand-preview-button">Email me a code</span>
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
  );
}

/** A hex field with its colour picker and an optional clear action. */
export function HexField({
  id,
  label,
  value,
  fallback,
  onChange,
  clearable,
}: {
  id: string;
  label: string;
  value: string | null;
  fallback: string;
  onChange: (value: string | null) => void;
  clearable?: boolean;
}) {
  const ok = !value || HEX.test(value);
  const picker = value && HEX.test(value) ? value.toLowerCase() : fallback;
  return (
    <div className="brand-field">
      <Label htmlFor={id}>{label}</Label>
      <div className="brand-row">
        <input
          type="color"
          className="brand-swatch"
          aria-label={`Pick ${label.toLowerCase()}`}
          value={picker}
          onChange={(e) => onChange(e.target.value)}
        />
        <Input
          className="brand-hex"
          id={id}
          value={value ?? ""}
          maxLength={7}
          placeholder={fallback}
          aria-invalid={!ok}
          onChange={(e) => onChange(e.target.value.trim() || null)}
        />
        {clearable && value && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            Clear
          </Button>
        )}
      </div>
    </div>
  );
}

export function uploadLogo(
  f: File | undefined,
  onLogo: (value: string) => void,
  onError: (message: string) => void,
) {
  if (!f) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) {
    onError("Upload a PNG, JPEG or WebP logo.");
    return;
  }
  if (f.size > LOGO_BYTES) {
    onError("Use a logo under 48 KB.");
    return;
  }
  const reader = new FileReader();
  reader.onerror = () =>
    onError("Could not read that image. Choose another file.");
  reader.onload = () => {
    onError("");
    onLogo(String(reader.result));
  };
  reader.readAsDataURL(f);
}

/** The review step: extracted tokens and live preview, all editable, then Apply. */
export function BrandReview({
  result,
  busy,
  error,
  onApply,
  onCancel,
}: {
  result: BrandImportResult;
  busy?: boolean;
  error?: string;
  onApply: (brand: Brand) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Brand>(() =>
    normalizeBrand(result.proposal),
  );
  const [localError, setLocalError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const set = <K extends keyof Brand>(key: K, value: Brand[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const accentOk = HEX.test(draft.accent);
  const secondaryOk = !draft.secondary || HEX.test(draft.secondary);
  const inkOk = !draft.ink || HEX.test(draft.ink);
  const surfaceOk = !draft.surface || HEX.test(draft.surface);
  const logoOk =
    !draft.logo ||
    draft.logo.startsWith("data:") ||
    /^https:\/\/[^\s]+$/i.test(draft.logo);
  const valid =
    !!draft.name.trim() &&
    accentOk &&
    secondaryOk &&
    inkOk &&
    surfaceOk &&
    logoOk;
  const palette = result.raw.colors.slice(0, 8);
  const candidates = result.raw.logoCandidates.slice(0, 4);
  const sourceLabel =
    result.source.kind === "domain"
      ? `from ${result.source.url ?? "your website"}`
      : result.source.kind === "pdf"
        ? `from ${result.source.filename || "your PDF"}`
        : "from your brand text";
  const pick = (hex: string) => {
    set("accent", hex);
    setLocalError("");
  };
  const apply = () => {
    if (!valid || busy) return;
    setLocalError("");
    onApply({
      ...draft,
      name: draft.name.trim(),
      accent: draft.accent.toLowerCase(),
      secondary: draft.secondary?.toLowerCase() ?? null,
      ink: draft.ink?.toLowerCase() ?? null,
      surface: draft.surface?.toLowerCase() ?? null,
      logo: draft.logo || null,
    });
  };
  return (
    <div className="brand-review">
      <div className="brand-review-head">
        <div>
          <h3>Review your brand</h3>
          <p className="settings-note">
            Extracted {sourceLabel}. Change anything that is off, then apply it
            to your apps. Nothing changes until you apply.
          </p>
        </div>
        {result.model === "nexus" && (
          <span className="brand-review-tag">Cleaned by Nexus</span>
        )}
      </div>
      {result.notes.length > 0 && (
        <ul className="brand-notes">
          {result.notes.map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
      )}
      <div className="brand-settings">
        <div className="brand-form">
          <fieldset>
            <legend>Identity</legend>
            <div className="brand-field">
              <Label htmlFor="import-name">Display name</Label>
              <Input
                id="import-name"
                value={draft.name}
                required
                maxLength={60}
                onChange={(e) => set("name", e.target.value)}
              />
            </div>
            <div className="brand-field">
              <Label htmlFor="import-logo">Logo</Label>
              <div className="brand-row">
                <Input
                  id="import-logo"
                  type="url"
                  aria-invalid={!logoOk}
                  inputMode="url"
                  placeholder="https://acme.com/logo.png"
                  value={draft.logo?.startsWith("data:") ? "Uploaded image" : draft.logo ?? ""}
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
                    uploadLogo(e.target.files?.[0], (v) => set("logo", v), setLocalError);
                    e.target.value = "";
                  }}
                />
              </div>
              {candidates.length > 0 && (
                <div className="brand-candidates" role="group" aria-label="Logo from the page">
                  {candidates.map((c) => (
                    <button
                      key={c.url}
                      type="button"
                      className="brand-candidate"
                      aria-pressed={draft.logo === c.url}
                      onClick={() => set("logo", c.url)}
                      title={c.url}
                    >
                      <img src={c.url} alt="" referrerPolicy="no-referrer" />
                      <span>{c.kind.replace("-", " ")}</span>
                    </button>
                  ))}
                </div>
              )}
              <p className={"brand-hint" + (logoOk ? "" : " is-error")}>
                {logoOk
                  ? "Use an HTTPS link or upload a PNG, JPEG or WebP under 48 KB."
                  : "Use a link that starts with https://"}
              </p>
            </div>
          </fieldset>
          <fieldset>
            <legend>Colours</legend>
            {palette.length > 0 && (
              <div className="brand-palette" role="group" aria-label="Colours found on the page">
                {palette.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    className="brand-palette-chip"
                    aria-pressed={draft.accent.toLowerCase() === c.hex}
                    aria-label={`Use ${c.hex} as accent${c.role ? ` (${c.role})` : ""}`}
                    title={`${c.hex}${c.role ? ` · ${c.role}` : ""}`}
                    onClick={() => pick(c.hex)}
                  >
                    <span
                      className="brand-palette-dot"
                      style={{ backgroundColor: c.hex }}
                    >
                      {draft.accent.toLowerCase() === c.hex && (
                        <Check size={12} color={onAccent(c.hex)} />
                      )}
                    </span>
                    <span className="brand-palette-hex">{c.hex}</span>
                  </button>
                ))}
              </div>
            )}
            <HexField
              id="import-accent"
              label="Accent colour"
              value={draft.accent}
              fallback={blankBrand.accent}
              onChange={(v) => set("accent", v ?? blankBrand.accent)}
            />
            <div className="brand-pair">
              <HexField
                id="import-secondary"
                label="Secondary colour"
                value={draft.secondary}
                fallback="#0a2540"
                clearable
                onChange={(v) => set("secondary", v)}
              />
              <HexField
                id="import-ink"
                label="Text colour"
                value={draft.ink}
                fallback={INK}
                clearable
                onChange={(v) => set("ink", v)}
              />
            </div>
            <HexField
              id="import-surface"
              label="Surface colour"
              value={draft.surface}
              fallback="#ffffff"
              clearable
              onChange={(v) => set("surface", v)}
            />
          </fieldset>
          <fieldset>
            <legend>Type and shape</legend>
            <div className="brand-field">
              <Label id="import-radius">Corners</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                aria-labelledby="import-radius"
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
                <Label htmlFor="import-font">Font</Label>
                <Select
                  id="import-font"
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
                <Label id="import-mode">Appearance</Label>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby="import-mode"
                  value={draft.mode}
                  onValueChange={(v) => v && set("mode", v as Mode)}
                >
                  <ToggleGroupItem value="light">Light</ToggleGroupItem>
                  <ToggleGroupItem value="dark">Dark</ToggleGroupItem>
                  <ToggleGroupItem value="auto">Device</ToggleGroupItem>
                </ToggleGroup>
              </div>
            </div>
            <div className="brand-field">
              <Label htmlFor="import-font-note">Font note</Label>
              <Input
                id="import-font-note"
                value={draft.fontNote}
                maxLength={240}
                placeholder="How the brand's font maps to a bundled font"
                onChange={(e) => set("fontNote", e.target.value)}
              />
            </div>
          </fieldset>
          <fieldset>
            <legend>Voice</legend>
            <div className="brand-field">
              <Label htmlFor="import-voice">Tone for copy</Label>
              <Textarea
                id="import-voice"
                value={draft.voice}
                maxLength={400}
                rows={3}
                placeholder="How your apps should sound in labels, empty states and messages."
                onChange={(e) => set("voice", e.target.value)}
              />
              <p className="brand-hint">
                The builder uses this when it writes text in new apps.
              </p>
            </div>
            <div className="brand-switch">
              <Switch
                id="import-powered"
                checked={draft.powered}
                onCheckedChange={(v) => set("powered", v)}
              />
              <Label htmlFor="import-powered">Show “Powered by Untl”</Label>
            </div>
          </fieldset>
          {(localError || error) && (
            <p className="brand-hint is-error" role="alert">
              {localError || error}
            </p>
          )}
          <div className="brand-actions">
            <Button
              type="button"
              disabled={busy || !valid}
              onClick={apply}
            >
              {busy ? "Applying…" : "Apply brand"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
        <BrandPreview draft={draft} />
      </div>
    </div>
  );
}
