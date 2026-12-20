// Ready-to-compose blocks. Data and persistence stay with the app.
import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AppHeader, PageBody } from "@/kit/layout";
import "./fonts.css";

type Intro = { title: string; description: string };

export function FeatureHero({ title, description, eyebrow, actions, children }: Intro & {
  eyebrow?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-8 border-b pb-8 sm:py-12">
      <div className="min-w-0 flex-1 basis-96 wrap-anywhere">
        {eyebrow && <p className="kit-label mb-4">{eyebrow}</p>}
        <h1 className="kit-title kit-hero max-w-[18ch] font-semibold">{title}</h1>
        <p className="mt-4 max-w-[52ch] text-lg text-muted-foreground">{description}</p>
        {actions && <div className="mt-6 flex flex-wrap gap-3">{actions}</div>}
      </div>
      {children && <div className="kit-feature min-w-0 flex-1 basis-72 p-6 sm:p-8">{children}</div>}
    </header>
  );
}

type Track = { name: string; description: string; count: number };

export function PortalHome({ tracks, onRegister, children, ...intro }: Intro & {
  eyebrow?: string;
  tracks: Track[];
  onRegister: (track: string) => void;
  children?: ReactNode;
}) {
  return (
    <PageBody>
      <FeatureHero {...intro} />
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold tracking-tight">Choose a track</h2>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {tracks.map(({ name, description, count }, index) => (
            <article key={name} className="kit-feature flex min-w-0 flex-col items-start gap-3 p-6 wrap-anywhere">
              <p className="kit-label flex w-full flex-wrap justify-between gap-2">
                <span>Track {String(index + 1).padStart(2, "0")}</span>
                <span>{count} {count === 1 ? "team" : "teams"}</span>
              </p>
              <h3 className="mt-3 text-2xl font-semibold tracking-tight">{name}</h3>
              <p className="mb-4 flex-1 text-muted-foreground">{description}</p>
              <Button variant="outline" onClick={() => onRegister(name)} aria-label={`Register for ${name}`}>
                Register team <ArrowUpRight aria-hidden />
              </Button>
            </article>
          ))}
        </div>
      </section>
      {children}
    </PageBody>
  );
}

export function DashboardPanel({ title, description, actions, metrics, children }: Intro & {
  actions?: ReactNode;
  metrics: { label: string; value: string | number }[];
  children: ReactNode;
}) {
  return (
    <>
      <AppHeader title={title} description={description} actions={actions} />
      <PageBody>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-5">
          {metrics.map(({ label, value }) => (
            <div key={label} className="min-w-0 wrap-anywhere">
              <dt className="kit-label">{label}</dt>
              <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="overflow-x-auto rounded-xl border bg-card p-4 sm:p-6">{children}</div>
      </PageBody>
    </>
  );
}

export function FormFlow({ title, description, submit, onSave, children, result }: Intro & {
  submit: string;
  onSave: (values: FormData) => Promise<void>;
  children: ReactNode;
  result: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await onSave(new FormData(event.currentTarget));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <AppHeader title={title} description={description} />
      <PageBody className="grid items-start md:grid-cols-2">
        <form onSubmit={save} className="kit-feature flex flex-col gap-5 p-5 sm:p-8">
          {children}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={saving}>{saving && <Spinner />}{saving ? "Saving..." : submit}</Button>
        </form>
        <section aria-live="polite" className="p-4 sm:p-8">{result}</section>
      </PageBody>
    </>
  );
}
