import { Plus, X } from "lucide-react";
import { parseAppFile, type Embed } from "./appFile";
import { MAX_EMBED_ORIGINS, originFromAddress } from "./embedOrigins";
import "./launchOptions.css";

export function embedOriginsOfDraft(s: {
  embed?: Embed | null;
  file?: string;
}): string[] {
  if (s.embed?.origins?.length)
    return s.embed.origins.slice(0, MAX_EMBED_ORIGINS);
  if (s.file) {
    try {
      const parts = parseAppFile(s.file);
      if (parts.embed?.origins?.length)
        return parts.embed.origins.slice(0, MAX_EMBED_ORIGINS);
    } catch {
      // A file that cannot be read adds no sites.
    }
  }
  return [];
}

export function embedChoiceOf(sites: string[], hosted: boolean) {
  const origins: string[] = [];
  let invalid = false;
  for (const raw of sites) {
    if (!raw.trim()) continue;
    const origin = originFromAddress(raw, hosted);
    if (!origin) {
      invalid = true;
      continue;
    }
    if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, invalid };
}

export function LaunchAssistantFields({
  on,
  name,
  instruction,
  onToggle,
  onName,
  onInstruction,
}: {
  on: boolean;
  name: string;
  instruction: string;
  onToggle: (value: boolean) => void;
  onName: (value: string) => void;
  onInstruction: (value: string) => void;
}) {
  return (
    <div className="lo-assistant">
      <label className="lo-switch">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onToggle(e.target.checked)}
        />
        Let people ask this app
      </label>
      {on && (
        <>
          <label>
            Name
            <input
              type="text"
              value={name}
              maxLength={60}
              onChange={(e) => onName(e.target.value)}
            />
          </label>
          <label>
            How should it answer? (optional)
            <input
              type="text"
              value={instruction}
              maxLength={1200}
              placeholder="Keep answers short and point to the records you used."
              onChange={(e) => onInstruction(e.target.value)}
            />
          </label>
        </>
      )}
      <p className="studio-note">
        Guests ask from this app's records, saved answers and attached data.
      </p>
    </div>
  );
}

export function LaunchSites({
  hosted,
  sites,
  onChange,
  bare,
}: {
  hosted: boolean;
  sites: string[];
  onChange: (sites: string[]) => void;
  // Inside a closed section of the Publish panel: no summary of its own.
  bare?: boolean;
}) {
  const rows = sites.length ? sites : [""];
  const set = (index: number, value: string) =>
    onChange(rows.map((v, i) => (i === index ? value : v)));
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    onChange(next.length ? next : [""]);
  };
  const hasBad = rows.some(
    (value) => value.trim() !== "" && !originFromAddress(value, hosted),
  );
  const body = (
    <>
      {rows.map((value, index) => {
        const bad = value.trim() !== "" && !originFromAddress(value, hosted);
        return (
          <div className="lo-site-row" key={index}>
            <label>
              Site address
              <input
                type="url"
                value={value}
                placeholder="https://example.com"
                aria-invalid={bad}
                onChange={(e) => set(index, e.target.value)}
              />
            </label>
            <button
              type="button"
              className="lo-remove"
              onClick={() => remove(index)}
              aria-label={"Remove site " + (index + 1)}
            >
              <X size={15} aria-hidden="true" />
            </button>
            {bad && (
              <p className="lo-error" role="alert">
                Use an address like https://example.com
              </p>
            )}
          </div>
        );
      })}
      {rows.length < MAX_EMBED_ORIGINS && (
        <button
          type="button"
          className="studio-tool lo-add"
          onClick={() => onChange([...rows, ""])}
        >
          <Plus size={15} aria-hidden="true" />
          Add a site
        </button>
      )}
    </>
  );
  if (bare)
    return (
      <div className="lo-sites">
        <p className="studio-note">
          Sites that may show this app inside their pages.
        </p>
        {body}
      </div>
    );
  return (
    <details
      className="lo-sites"
      onToggle={(e) => {
        // Keep the plain error in view while an address needs fixing.
        if (!e.currentTarget.open && hasBad) e.currentTarget.open = true;
      }}
    >
      <summary>Show it inside another site</summary>
      {body}
    </details>
  );
}
