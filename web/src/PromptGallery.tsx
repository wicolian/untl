import { useState } from "react";
import { ArrowRight } from "lucide-react";
import {
  fillPrompt,
  galleryCategories,
  galleryPrompts,
  type GalleryCategory,
  type GalleryPrompt,
} from "./prompts";
import "./gallery.css";

// A tiny line drawing of the shape the prompt makes. No images to load.
function TinyPreview({ kind }: { kind: GalleryPrompt["preview"] }) {
  return (
    <svg
      className="gal-art"
      viewBox="0 0 120 68"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="0.5" y="0.5" width="119" height="67" rx="7" className="gal-frame" />
      {kind === "dashboard" && (
        <>
          <rect x="8" y="8" width="30" height="12" rx="2" className="gal-box" />
          <rect x="45" y="8" width="30" height="12" rx="2" className="gal-box" />
          <rect x="82" y="8" width="30" height="12" rx="2" className="gal-box" />
          <polyline
            points="10,52 28,40 44,45 62,28 80,34 96,22 110,26"
            className="gal-line"
          />
          <rect x="8" y="58" width="104" height="1" className="gal-rule" />
        </>
      )}
      {kind === "approval" && (
        <>
          {[14, 32, 50].map((y, i) => (
            <g key={y}>
              <circle cx="14" cy={y} r="3" className={i === 0 ? "gal-dot-on" : "gal-dot"} />
              <rect x="23" y={y - 2.5} width={i === 0 ? 52 : 44} height="5" rx="2.5" className="gal-bar" />
              <rect x="86" y={y - 4} width="24" height="8" rx="4" className={i === 0 ? "gal-pill-on" : "gal-pill"} />
            </g>
          ))}
        </>
      )}
      {kind === "integration" && (
        <>
          <rect x="8" y="20" width="34" height="28" rx="3" className="gal-box" />
          <rect x="78" y="20" width="34" height="28" rx="3" className="gal-box-on" />
          <path d="M 44 34 H 76" className="gal-line" />
          <path d="M 70 29 L 76 34 L 70 39" className="gal-line" />
          <circle cx="25" cy="34" r="3" className="gal-dot-on" />
          <circle cx="95" cy="34" r="3" className="gal-dot-on" />
          <rect x="8" y="54" width="104" height="1" className="gal-rule" />
        </>
      )}
      {kind === "portal" && (
        <>
          <rect x="30" y="8" width="60" height="52" rx="4" className="gal-box" />
          <rect x="37" y="16" width="34" height="4" rx="2" className="gal-bar" />
          <rect x="37" y="25" width="46" height="8" rx="2" className="gal-field" />
          <rect x="37" y="37" width="46" height="8" rx="2" className="gal-field" />
          <rect x="37" y="49" width="22" height="6" rx="3" className="gal-pill-on" />
        </>
      )}
      {kind === "tracker" && (
        <>
          <rect x="8" y="10" width="104" height="8" rx="2" className="gal-box" />
          {[26, 38, 50].map((y) => (
            <g key={y}>
              <rect x="8" y={y} width="44" height="4" rx="2" className="gal-bar" />
              <rect x="64" y={y} width="18" height="4" rx="2" className="gal-bar" />
              <rect x="92" y={y} width="20" height="4" rx="2" className="gal-pill" />
            </g>
          ))}
        </>
      )}
      {kind === "board" && (
        <>
          {[8, 45, 82].map((x, i) => (
            <g key={x}>
              <rect x={x} y="8" width="30" height="6" rx="2" className="gal-bar" />
              <rect x={x} y="18" width="30" height="16" rx="2" className="gal-box" />
              {i !== 2 && <rect x={x} y="38" width="30" height="16" rx="2" className="gal-box" />}
              {i === 0 && <rect x={x} y="50" width="30" height="8" rx="2" className="gal-box" />}
            </g>
          ))}
        </>
      )}
      {kind === "poll" && (
        <>
          {[
            [14, 84],
            [28, 58],
            [42, 40],
            [56, 24],
          ].map(([y, w], i) => (
            <g key={y}>
              <rect x="10" y={y} width="22" height="5" rx="2.5" className="gal-bar" />
              <rect x="38" y={y} width={w} height="5" rx="2.5" className={i === 0 ? "gal-pill-on" : "gal-pill"} />
            </g>
          ))}
        </>
      )}
      {kind === "checklist" && (
        <>
          {[16, 32, 48].map((y, i) => (
            <g key={y}>
              <rect x="10" y={y - 5} width="10" height="10" rx="2.5" className={i < 2 ? "gal-pill-on" : "gal-box"} />
              <rect x="26" y={y - 2.5} width={i === 1 ? 56 : 72} height="5" rx="2.5" className="gal-bar" />
            </g>
          ))}
        </>
      )}
    </svg>
  );
}

export function PromptGallery({
  onPick,
  disabled,
  compact,
}: {
  onPick: (prompt: string) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [category, setCategory] = useState<GalleryCategory>("sales");
  const [values, setValues] = useState<Record<string, string>>({});
  const shown = galleryPrompts.filter((p) => p.category === category);
  return (
    <section
      className={"gal" + (compact ? " is-compact" : "")}
      aria-label="Start from a prompt"
    >
      <div className="gal-head">
        <div>
          <h2>Start from a prompt</h2>
          <p>Pick a job, change the names, and get a plan to approve.</p>
        </div>
      </div>
      <div className="gal-tabs" role="tablist" aria-label="Prompt categories">
        {galleryCategories.map((c) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            aria-selected={category === c.key}
            className="gal-tab"
            onClick={() => setCategory(c.key)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="gal-grid" role="tabpanel">
        {shown.map((prompt) => (
          <article className="gal-card" key={prompt.id}>
            <div className="gal-top">
              <TinyPreview kind={prompt.preview} />
              <p className="gal-outcome">{prompt.outcome}</p>
            </div>
            <div className="gal-chips">
              {prompt.chips.map((chip) => {
                const id = prompt.id + ":" + chip.key;
                return (
                  <label className="gal-chip" key={chip.key} htmlFor={id}>
                    <span>{chip.label}</span>
                    <input
                      id={id}
                      value={values[id] ?? chip.value}
                      maxLength={40}
                      onChange={(e) =>
                        setValues((v) => ({ ...v, [id]: e.target.value }))
                      }
                    />
                  </label>
                );
              })}
            </div>
            <button
              type="button"
              className="gal-pick"
              disabled={disabled}
              onClick={() => onPick(fillPrompt(prompt, values))}
            >
              Plan this
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
