// Ready-to-compose blocks. Data and persistence stay with the app.
import { Children, isValidElement, useState, type FormEvent, type ReactNode } from "react";
import { HeroBand, FeatureCards, Leaderboard, Timeline } from "@/kit/showcase";
import { SampleData } from "@/kit/sample";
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

type Track = { name: string; description: string; count: number; names?: string[] };

export function PortalHome({ tracks, onRegister, children, schedule, ...intro }: Intro & {
  eyebrow?: string;
  tracks: Track[];
  onRegister: (track: string) => void;
  schedule?: { time: string; title: string; description?: string }[];
  children?: ReactNode;
}) {
  // A portal can bring its own preview with the live tabs as its fallback.
  // In that case leave the full width for it and offer Clear sample only once.
  const customPreview = Children.toArray(children).some(child => isValidElement(child) && child.type === SampleData);
  const total = tracks.reduce((sum, track) => sum + track.count, 0);
  return (
    <PageBody>
      <HeroBand {...intro} counters={[{ label: "Tracks", value: tracks.length }, { label: "Teams", value: total }]} />
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold tracking-tight">Choose a track to register</h2>
        <FeatureCards
          items={tracks.map(({ name, description, count, names }) => ({
            title: name, description, names, tag: count === 1 ? "1 team" : `${count} teams`,
          }))}
          onOpen={item => onRegister(item.title)}
        />
      </section>
      <div className="kit-grid items-start">
        <section className="space-y-5 py-4">
          <h2 className="text-xl font-semibold tracking-tight">How it works</h2>
          <Timeline items={schedule ?? [
            { time: "01", title: "Register your team" },
            { time: "02", title: "Submit a project" },
            { time: "03", title: "Judges review the entries" },
          ]} />
        </section>
        {!customPreview && <SampleData empty={total === 0}>
          <h3 className="font-semibold">Team standings</h3>
          <Leaderboard unit="points" entries={[
            { name: "River Club", score: 9, names: ["Ari Shaw", "Jun Lee", "Ira Rao"] },
            { name: "Night Shift", score: 8, names: ["Mel Ray", "Kai Reed"] },
            { name: "Open Book", score: 7, names: ["Liv Das", "Jo Bell"] },
          ]} />
        </SampleData>}
      </div>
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
      <PageBody className="kit-dashboard">
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-5">
          {metrics.map(({ label, value }) => (
            <div key={label} className="min-w-0 wrap-anywhere">
              <dt className="kit-label">{label}</dt>
              <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="kit-workspace overflow-x-auto rounded-xl border bg-card p-4 sm:p-6">{children}</div>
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
        <section aria-live="polite" className="kit-result p-4 sm:p-8">{result}</section>
      </PageBody>
    </>
  );
}
