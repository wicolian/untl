import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NumberRoll } from "@/kit/hairline/number-roll";
import "./fonts.css";
import "./showcase.css";

type Intro = { title: string; description: string; eyebrow?: string };
type Counter = { label: string; value: number };

// Draw a different contour field on each cover. No images, remote fonts or random layout.
function Cover({ index }: { index: number }) {
  return (
    <svg className="kit-cover" viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <circle cx={index % 2 ? 110 : 290} cy="64" r="40" fill="currentColor" opacity=".25" />
      <g fill="none" stroke="currentColor" strokeWidth="1.3" opacity=".78">
        {Array.from({ length: 28 }, (_, i) => {
          const y = 12 + i * 6;
          switch (index % 3) {
            case 0: return <path key={i} d={`M-10 ${y} Q95 ${y + 122} 208 ${y + 34} T410 ${y - 18}`} />;
            case 1: return <ellipse key={i} cx={184 + i * 4} cy="156" rx={216 - i * 5} ry={174 - i * 5} />;
            default: return <path key={i} d={`M-10 ${y + 51} C130 ${y - 120} 270 ${220 - i * 5} 410 ${y - 70}`} />;
          }
        })}
      </g>
    </svg>
  );
}

export function HeroBand({ title, description, eyebrow, counters = [], actions, children }: Intro & {
  counters?: Counter[];
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="kit-band">
      <div className="relative min-w-0 wrap-anywhere">
        {eyebrow && <p className="kit-label mb-4">{eyebrow}</p>}
        <h1 className="kit-title kit-hero max-w-[18ch] font-semibold">{title}</h1>
        <p className="mt-4 max-w-[48ch] text-base text-pretty sm:text-lg">{description}</p>
        {actions && <div className="mt-6 flex flex-wrap gap-3">{actions}</div>}
      </div>
      <div className="kit-band-art"><Cover index={0} /></div>
      {counters.length > 0 && (
        <dl className="kit-counts">
          {counters.map(({ label, value }) => (
            <div key={label} className="flex min-w-0 flex-col-reverse">
              <dt className="kit-label wrap-anywhere">{label}</dt>
              <dd className="kit-title text-3xl tabular-nums">
                <NumberRoll value={value} from={0} duration={450} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {children && <div className="relative col-span-full min-w-0">{children}</div>}
    </header>
  );
}

export function AvatarStack({ names }: { names: readonly string[] }) {
  if (!names.length) return null;
  return (
    <span className="kit-avatars" role="img" aria-label={names.join(", ")} title={names.join(", ")}>
      {names.slice(0, 4).map((name, i) => (
        <span key={i}>{name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase()}</span>
      ))}
      {names.length > 4 && <span>+{names.length - 4}</span>}
    </span>
  );
}

type Feature = { title: string; description: string; tag?: string; names?: string[]; media?: ReactNode };
export function FeatureCards({ items, onOpen }: {
  items: readonly Feature[];
  onOpen?: (item: Feature, index: number) => void;
}) {
  return (
    <div className="kit-grid kit-arrive">
      {items.map((item, i) => (
        <article key={item.title} className="kit-feature kit-tile">
          <div className="kit-media">{item.media ?? <Cover index={i} />}</div>
          <div className="flex flex-1 flex-col gap-3 p-5 sm:p-6">
            {item.tag && <p className="kit-label">{item.tag}</p>}
            <h3 className="text-2xl font-semibold tracking-tight">
              {onOpen ? (
                <Button type="button" variant="link" className="kit-open" onClick={() => onOpen(item, i)}>
                  {item.title}<ArrowUpRight aria-hidden className="size-5 shrink-0" />
                </Button>
              ) : item.title}
            </h3>
            <p className="flex-1 text-muted-foreground">{item.description}</p>
            {item.names && <AvatarStack names={item.names} />}
          </div>
        </article>
      ))}
    </div>
  );
}

export function DetailPage({ title, description, eyebrow, cover, onBack, children }: Intro & {
  cover?: ReactNode;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <article className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-6 sm:p-8">
      <Button variant="outline" className="self-start" onClick={onBack}>Back</Button>
      <div className="kit-media h-48 overflow-hidden rounded-xl sm:h-72">{cover ?? <Cover index={1} />}</div>
      <div className="wrap-anywhere">
        {eyebrow && <p className="kit-label mb-3">{eyebrow}</p>}
        <h1 className="kit-title">{title}</h1>
        <p className="mt-3 text-lg text-muted-foreground">{description}</p>
      </div>
      {children}
    </article>
  );
}

export function Timeline({ items }: { items: readonly { time: string; title: string; description?: string }[] }) {
  return (
    <ol className="kit-timeline kit-arrive">
      {items.map(({ time, title, description }, i) => (
        <li key={i}>
          <span className="kit-label">{time}</span>
          <div><h3 className="font-semibold">{title}</h3>
            {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Leaderboard({ entries, unit }: {
  entries: readonly { name: string; score: number; names?: string[] }[];
  unit: string;
}) {
  const sorted = [...entries].sort((a, b) => b.score - a.score);
  let rank = 0;
  return (
    <ol className="kit-arrive divide-y">
      {sorted.map(({ name, score, names }, i) => {
        if (!i || sorted[i - 1].score !== score) rank = i + 1;
        return (
          <li key={name} className="flex flex-wrap items-center gap-3 py-4">
            <span className="kit-label">{String(rank).padStart(2, "0")}</span>
            <strong className="min-w-0 flex-1 wrap-anywhere">{name}</strong>
            {names && <AvatarStack names={names} />}
            <span className="font-semibold tabular-nums"><NumberRoll from={0} value={score} duration={420} /> {unit}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function FAQ({ items }: { items: readonly { question: string; answer: ReactNode }[] }) {
  return (
    <div className="divide-y">
      {items.map(({ question, answer }) => (
        <details key={question} className="py-4 wrap-anywhere">
          <summary className="cursor-pointer font-semibold focus-visible:outline-2">{question}</summary>
          <div className="mt-3 max-w-prose text-muted-foreground">{answer}</div>
        </details>
      ))}
    </div>
  );
}

export function PricingTiers({ tiers, selected, onChoose }: {
  tiers: readonly { name: string; price: string; features: string[] }[];
  selected?: string;
  onChoose: (name: string) => void;
}) {
  return (
    <div className="kit-grid kit-arrive">
      {tiers.map(({ name, price, features }) => (
        <section key={name} className="kit-feature flex flex-col gap-5 p-6 wrap-anywhere">
          <h3 className="kit-label">{name}</h3>
          <p className="text-3xl font-semibold tracking-tight">{price}</p>
          <ul className="flex-1 space-y-3">{features.map(f => <li key={f}>{f}</li>)}</ul>
          <Button variant={selected === name ? "default" : "outline"} disabled={selected === name} onClick={() => onChoose(name)}>
            {selected === name ? "Selected" : "Choose"} {name}
          </Button>
        </section>
      ))}
    </div>
  );
}

export function KanbanBoard({ columns }: { columns: readonly { title: string; cards: ReactNode[] }[] }) {
  return (
    <div className="kit-grid">
      {columns.map(({ title, cards }) => (
        <section key={title} className="min-w-0 rounded-xl bg-muted p-3 wrap-anywhere">
          <h3 className="flex items-center justify-between gap-2 p-2 pb-4 font-semibold">{title}<span className="kit-label">{cards.length}</span></h3>
          <div className="kit-arrive grid gap-3">
            {cards.length ? cards.map((card, i) => <div className="kit-ticket rounded-lg border bg-card p-4" key={i}>{card}</div>)
              : <p className="p-4 text-sm text-muted-foreground">No items in this stage.</p>}
          </div>
        </section>
      ))}
    </div>
  );
}

export function MultiStepForm({ steps, submit, onSave }: {
  steps: readonly { title: string; fields: ReactNode }[];
  submit: string;
  onSave: (values: FormData) => Promise<void>;
}) {
  const [at, setAt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const last = at === steps.length - 1;
  if (!steps[at]) return null;
  return (
    <form className="kit-feature mx-auto max-w-xl space-y-6 p-6 sm:p-8" onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      setError("");
      if (!last) { setAt(at + 1); return; }
      const values = new FormData(event.currentTarget);
      setSaving(true);
      try {
        await onSave(values);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save. Try again.");
      } finally {
        setSaving(false);
      }
    }}>
      <p aria-live="polite" className="kit-label">Step {at + 1} of {steps.length}</p>
      <progress className="h-1 w-full accent-primary" max={steps.length} value={at + 1} aria-label="Form progress" />
      {steps.map(({ title, fields }, i) => (
        <fieldset key={title} hidden={i !== at} disabled={i > at} className="min-w-0 space-y-4">
          <legend className="mb-4 text-xl font-semibold">{title}</legend>
          {fields}
        </fieldset>
      ))}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-between gap-3">
        {at > 0 && <Button type="button" variant="outline" disabled={saving} onClick={() => { setError(""); setAt(at - 1); }}>Back</Button>}
        <Button type="submit" disabled={saving}>{saving ? "Saving..." : last ? submit : "Next"}</Button>
      </div>
    </form>
  );
}
