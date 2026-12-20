import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/ui/Select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Check, Download, FileText, Upload } from "lucide-react";
import { api } from "./api";
import { optional } from "./optional";
import { BrandPreview, BrandReview, HexField } from "./brandUi";
import {
  blankBrand,
  contrast,
  FONTS,
  HEX,
  INK,
  normalizeBrand,
  onAccent,
  RADII,
  uploadLogo,
  type Brand,
  type BrandImportResult,
  type Font,
  type Mode,
} from "./brandUi";

export type { Brand };
export { FONTS, contrast, onAccent };

// Settings > Brand. The workspace's name, logo, colour, corners, font and
// light or dark choice for every page its end users see, plus a one-step
// import from a website, a PDF or pasted guidelines. The server checks every
// value again; this form only helps the owner pick good ones.

export function BrandSettings() {
  const [saved, setSaved] = useState<Brand | null>(null);
  const [draft, setDraft] = useState<Brand>(blankBrand);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const [domain, setDomain] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [pasted, setPasted] = useState("");
  const [importing, setImporting] = useState("");
  const [importError, setImportError] = useState("");
  const [review, setReview] = useState<BrandImportResult | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState("");
  const guidelines = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void optional<{ current: { plan: string } }>("/api/billing").then((r) => {
      if (r.state === "ok") setPlan(r.data.current.plan);
      else if (r.state === "missing") setPlan("free");
    });
  }, []);

  useEffect(() => {
    api<{ brand: Brand | null }>("/api/brand")
      .then((r) => {
        const brand = r.brand ? normalizeBrand(r.brand) : null;
        setSaved(brand);
        if (brand) setDraft(brand);
      })
      .catch(() => setError("Could not open the brand. Reload to try again."))
      .finally(() => setLoaded(true));
  }, []);

  const set = <K extends keyof Brand>(key: K, value: Brand[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setNote("");
  };
  const accentOk = HEX.test(draft.accent);
  const accent = accentOk ? draft.accent.toLowerCase() : blankBrand.accent;
  const on = onAccent(accent);
  const onWhite = contrast(accent, "#ffffff");
  const changed = JSON.stringify(saved ?? blankBrand) !== JSON.stringify(draft);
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
      const brand = normalizeBrand(r.brand);
      setSaved(brand);
      setDraft(brand);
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
      setDraft(blankBrand);
      setNote("Removed. End users see Untl again.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runImport(body: Record<string, string>, label: string) {
    setImportError("");
    setApplyError("");
    setImporting(label);
    try {
      const result = await api<BrandImportResult>("/api/brand/import", body);
      setReview(result);
    } catch (e) {
      setImportError((e as Error).message);
    } finally {
      setImporting("");
    }
  }
  function importDomain() {
    const value = domain.trim();
    if (!value || importing) return;
    void runImport({ url: value }, `Reading ${value}…`);
  }
  function importPasted() {
    const value = pasted.trim();
    if (!value || importing) return;
    void runImport({ text: value }, "Reading your guidelines…");
  }
  function importFile(f: File | undefined) {
    if (!f || importing) return;
    if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
      if (f.size > 2_500_000) {
        setImportError("Use a PDF under 2.5 MB.");
        return;
      }
      const reader = new FileReader();
      reader.onerror = () =>
        setImportError("Could not read that PDF. Choose another file.");
      reader.onload = () => {
        const data = String(reader.result);
        const base64 = data.includes(";base64,") ? data.split(";base64,")[1] : data;
        void runImport({ pdf: base64, filename: f.name }, `Reading ${f.name}…`);
      };
      reader.readAsDataURL(f);
      return;
    }
    if (f.type === "text/plain" || /\.(txt|md)$/i.test(f.name)) {
      const reader = new FileReader();
      reader.onerror = () =>
        setImportError("Could not read that file. Choose another file.");
      reader.onload = () =>
        void runImport({ text: String(reader.result), filename: f.name }, `Reading ${f.name}…`);
      reader.readAsText(f);
      return;
    }
    setImportError("Choose a PDF, a plain text file, or paste the guidelines below.");
  }
  async function applyImported(brand: Brand) {
    setApplying(true);
    setApplyError("");
    try {
      const r = await api<{ brand: Brand }>("/api/brand", {
        ...brand,
        logo: brand.logo || null,
      });
      const next = normalizeBrand(r.brand);
      setSaved(next);
      setDraft(next);
      setReview(null);
      setDomain("");
      setPasted("");
      setImportOpen(false);
      setNote("Brand applied. New pages and apps you launch use it.");
    } catch (e) {
      setApplyError((e as Error).message);
    } finally {
      setApplying(false);
    }
  }

  function upload(f: File | undefined) {
    uploadLogo(f, (value) => set("logo", value), setError);
  }

  return (
    <section id="settings-brand" className="settings-section">
      <h2>Brand</h2>
      <p className="settings-lede">
        How embedded apps, apps on your own domain and their sign-in page look
        to your customers.
      </p>
      {!loaded ? (
        <p className="settings-note">Opening brand…</p>
      ) : review ? (
        <BrandReview
          result={review}
          busy={applying}
          error={applyError}
          onApply={(brand) => void applyImported(brand)}
          onCancel={() => {
            setReview(null);
            setApplyError("");
          }}
        />
      ) : (
        <>
          <div className="brand-import" aria-label="Import your brand">
            <div className="brand-import-main">
              <div>
                <h3>Import your brand</h3>
                <p className="brand-hint">
                  Bring in your colours, fonts, logo and voice from your
                  website or brand guidelines. You review everything before it
                  is applied.
                </p>
              </div>
              <form
                className="brand-import-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  importDomain();
                }}
              >
                <Input
                  aria-label="Website address"
                  inputMode="url"
                  placeholder="acme.com"
                  value={domain}
                  disabled={!!importing}
                  onChange={(e) => setDomain(e.target.value)}
                />
                <Button
                  type="submit"
                  variant="outline"
                  disabled={!domain.trim() || !!importing}
                >
                  <Download size={15} />
                  {importing ? "Reading…" : "Import from website"}
                </Button>
              </form>
              <div className="brand-import-more">
                <button
                  type="button"
                  className="u-link"
                  aria-expanded={importOpen}
                  onClick={() => setImportOpen((v) => !v)}
                >
                  <FileText size={14} /> Upload a PDF or paste brand guidelines
                </button>
                {importOpen && (
                  <div className="brand-import-panel">
                    <div className="brand-row">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!!importing}
                        onClick={() => guidelines.current?.click()}
                      >
                        <Upload size={15} /> Choose PDF or text file
                      </Button>
                      <span className="brand-hint">PDF under 2.5 MB</span>
                      <input
                        ref={guidelines}
                        type="file"
                        hidden
                        accept="application/pdf,.pdf,text/plain,.txt,.md"
                        onChange={(e) => {
                          importFile(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </div>
                    <div className="brand-field">
                      <Label htmlFor="brand-paste">Or paste your guidelines</Label>
                      <Textarea
                        id="brand-paste"
                        rows={4}
                        value={pasted}
                        maxLength={60000}
                        disabled={!!importing}
                        placeholder="Paste colours (#1a1a1a), fonts, logo rules and tone of voice…"
                        onChange={(e) => setPasted(e.target.value)}
                      />
                      <div>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={!pasted.trim() || !!importing}
                          onClick={importPasted}
                        >
                          {importing ? "Reading…" : "Import pasted text"}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              {importing && (
                <p className="brand-hint" role="status">
                  {importing}
                </p>
              )}
              {importError && (
                <p className="brand-hint is-error" role="alert">
                  {importError}
                </p>
              )}
            </div>
          </div>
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
                    {[blankBrand.accent, "#08765d", "#a0441b", "#713ab0", INK].map(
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
                <div className="brand-pair">
                  <HexField
                    id="brand-secondary"
                    label="Secondary colour"
                    value={draft.secondary}
                    fallback="#0a2540"
                    clearable
                    onChange={(v) => set("secondary", v)}
                  />
                  <HexField
                    id="brand-ink"
                    label="Text colour"
                    value={draft.ink}
                    fallback={INK}
                    clearable
                    onChange={(v) => set("ink", v)}
                  />
                </div>
                <HexField
                  id="brand-surface"
                  label="Surface colour"
                  value={draft.surface}
                  fallback="#ffffff"
                  clearable
                  onChange={(v) => set("surface", v)}
                />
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
                <div className="brand-field">
                  <Label htmlFor="brand-font-note">Font note</Label>
                  <Input
                    id="brand-font-note"
                    value={draft.fontNote}
                    maxLength={240}
                    placeholder="Which bundled font replaced the brand's own font"
                    onChange={(e) => set("fontNote", e.target.value)}
                  />
                </div>
                <div className="brand-field">
                  <Label htmlFor="brand-voice">Voice for copy</Label>
                  <Textarea
                    id="brand-voice"
                    rows={2}
                    maxLength={400}
                    value={draft.voice}
                    placeholder="How apps should sound in labels, empty states and messages."
                    onChange={(e) => set("voice", e.target.value)}
                  />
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
            <BrandPreview draft={draft} />
          </div>
        </>
      )}
    </section>
  );
}
