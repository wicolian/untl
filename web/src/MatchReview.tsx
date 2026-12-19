import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, GitMerge, History, Split, X } from "lucide-react";
import { ApiError, api } from "./api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

/** One source record as the review shows it. */
type SourceRecord = {
  source: string;
  id: string;
  label: string;
  provider?: string | null;
  name: string;
  fields: { name: string; value: string }[];
  record?: string | null;
};
type Candidate = {
  a: SourceRecord;
  b: SourceRecord;
  kind: "crm" | "domain" | "name" | "similar";
  score: number;
  reason: string;
};
type Matched = {
  record: string;
  id: string;
  name: string;
  made: boolean;
  members: { source: string; id: string; reason: string; label: string }[];
};
type Review = {
  object: string;
  candidates: Candidate[];
  records: Matched[];
  sources: { source: string; label: string; kind: "object" | "list"; provider?: string | null }[];
  fields: string[];
  auto: boolean;
  precedence: Record<string, string>;
  autoAccepted?: number;
};
type Summary = { object: string; possible: number; merged: number; auto: boolean };
type MatchEvent = {
  id: string;
  kind: "merge" | "split" | "reject";
  actor: string;
  at: number;
  reason?: string | null;
};

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Identity matching on the Business map: the "conflict" state. When the same
 * account sits in more than one source, the map says how many possible
 * matches wait, and the owner reviews them side by side. Server rules:
 * src/identity.rs, docs/identity.md.
 */
export default function MatchReview({
  onChanged,
}: {
  /** Reload the map and announce what changed. */
  onChanged: (message: string) => void;
}) {
  const [objects, setObjects] = useState<Summary[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    api<{ objects: Summary[] }>("/api/matches")
      .then((out) => setObjects(out.objects))
      .catch(() => setObjects([]));
  }, []);
  useEffect(load, [load]);
  const shown = objects.filter((o) => o.possible > 0 || o.merged > 0);
  if (shown.length === 0) return null;
  return (
    <section aria-label="Possible matches" className="flex flex-col gap-2">
      {shown.map((o) => (
        <div
          key={o.object}
          className={
            "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius)] border px-4 py-3 " +
            (o.possible > 0
              ? "border-[color-mix(in_srgb,var(--accent)_35%,var(--line))] bg-[var(--tint)]"
              : "border-[var(--line)] bg-[var(--panel)]")
          }
        >
          <GitMerge
            size={16}
            strokeWidth={1.5}
            aria-hidden="true"
            className={o.possible > 0 ? "text-[var(--accent)]" : "text-[var(--quiet)]"}
          />
          <p className="m-0 min-w-[220px] flex-1 text-[13px] text-[var(--body)]">
            {o.possible > 0 ? (
              <>
                <strong className="font-semibold text-[var(--ink)]">
                  {plural(o.possible, "possible match", "possible matches")}
                </strong>{" "}
                in {o.object}. The same company may be in more than one source.
              </>
            ) : (
              <>
                <strong className="font-semibold text-[var(--ink)]">{o.object}</strong>:{" "}
                {plural(o.merged, "record", "records")} matched across sources. Apps
                read each as one.
              </>
            )}
          </p>
          <Button
            size="sm"
            variant={o.possible > 0 ? "default" : "outline"}
            onClick={() => setOpen(o.object)}
          >
            {o.possible > 0 ? "Review matches" : "See matches"}
          </Button>
        </div>
      ))}
      {open && (
        <ReviewDialog
          object={open}
          onClose={() => {
            setOpen(null);
            load();
          }}
          onChanged={(message) => {
            load();
            onChanged(message);
          }}
        />
      )}
    </section>
  );
}

function ReviewDialog({
  object,
  onClose,
  onChanged,
}: {
  object: string;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [said, say] = useState("");
  const base = `/api/matches/${encodeURIComponent(object)}`;

  useEffect(() => {
    // Opening runs auto-accept first when it is on. Builders and viewers
    // may not change matches, so they read the review as it is.
    api<Review>(`${base}/scan`, {})
      .catch((e: unknown) =>
        e instanceof ApiError && e.status === 403 ? api<Review>(base) : Promise.reject(e),
      )
      .then((out) => {
        setReview(out);
        if (out.autoAccepted)
          say(`${plural(out.autoAccepted, "match", "matches")} with the same domain or CRM id accepted on their own.`);
      })
      .catch((e: Error) => setError(e.message));
  }, [base]);

  const act = (key: string, path: string, body: unknown, message: string) => {
    setBusy(key);
    setError("");
    api<Review>(`${base}/${path}`, body)
      .then((out) => {
        setReview(out);
        say(message);
        onChanged(message);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(""));
  };

  const pairKey = (c: Candidate) => `${c.a.source}|${c.a.id}~${c.b.source}|${c.b.id}`;
  const ref = (r: SourceRecord) => ({ source: r.source, id: r.id });

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Matches for {object}</DialogTitle>
          <DialogDescription>
            Pick Same company to read two records as one. Each source keeps its
            record, and you can split a match later.
          </DialogDescription>
        </DialogHeader>
        <p className="sr-only" role="status">
          {said}
        </p>
        {error && (
          <p role="alert" className="m-0 rounded-md bg-[var(--danger-tint)] px-3 py-2 text-[13px] text-[var(--danger)]">
            {error}
          </p>
        )}
        {!review && !error && <p className="m-0 text-[13px] text-[var(--quiet)]">Finding matches…</p>}
        {review && (
          <>
            <section aria-labelledby="mr-open" className="flex flex-col gap-3">
              <h3 id="mr-open" className="m-0 text-[13px] font-semibold text-[var(--ink)]">
                To review{review.candidates.length > 0 && ` (${review.candidates.length})`}
              </h3>
              {review.candidates.length === 0 ? (
                <p className="m-0 flex items-center gap-2 rounded-md bg-[var(--positive)] px-3 py-2 text-[13px] text-[var(--green)]">
                  <Check size={15} strokeWidth={1.5} aria-hidden="true" />
                  Nothing left to review. New records are checked each time you open this.
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {review.candidates.map((c) => {
                    const key = pairKey(c);
                    return (
                      <li key={key} className="rounded-[var(--radius)] border border-[var(--line)] bg-[var(--panel)] p-3">
                        <p className="m-0 mb-2 text-[12.5px] font-medium text-[var(--body)]">{c.reason}</p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <RecordCard record={c.a} />
                          <RecordCard record={c.b} />
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            disabled={!!busy}
                            onClick={() =>
                              act(key, "accept", { a: ref(c.a), b: ref(c.b) }, `Matched. Apps now read one ${c.a.name}.`)
                            }
                          >
                            <GitMerge strokeWidth={1.5} aria-hidden="true" />
                            {busy === key ? "Matching…" : "Same company"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!!busy}
                            onClick={() =>
                              act(key, "reject", { a: ref(c.a), b: ref(c.b) }, "Kept apart. This pair will not be suggested again.")
                            }
                          >
                            <X strokeWidth={1.5} aria-hidden="true" />
                            Different
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {review.records.length > 0 && (
              <section aria-labelledby="mr-done" className="flex flex-col gap-2">
                <h3 id="mr-done" className="m-0 text-[13px] font-semibold text-[var(--ink)]">
                  Matched ({review.records.length})
                </h3>
                <ul className="m-0 flex list-none flex-col divide-y divide-[var(--line)] rounded-[var(--radius)] border border-[var(--line)] p-0">
                  {review.records.map((r) => (
                    <MatchedRow
                      key={r.record}
                      object={object}
                      record={r}
                      busy={!!busy}
                      onSplit={() =>
                        act(r.record, "split", { record: r.record }, `Split. Each source shows its own ${r.name} again.`)
                      }
                    />
                  ))}
                </ul>
              </section>
            )}

            <Settings review={review} busy={!!busy} onSave={(body, message) => act("settings", "settings", body, message)} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecordCard({ record }: { record: SourceRecord }) {
  return (
    <div className="min-w-0 rounded-md bg-[var(--well)] px-3 py-2">
      <div className="mb-1 flex items-center gap-2">
        <span className="truncate rounded-full border border-[var(--line-strong)] px-2 text-[11.5px] text-[var(--body)]">
          {record.label}
        </span>
        {record.source.startsWith("map:") && (
          <span className="text-[11.5px] text-[var(--quiet)]">on the map</span>
        )}
        {record.record && (
          <span className="rounded-full bg-[var(--positive)] px-2 text-[11.5px] font-medium text-[var(--green)]">
            Already matched
          </span>
        )}
      </div>
      <p className="m-0 truncate text-[14px] font-semibold text-[var(--ink)]">{record.name}</p>
      <dl className="m-0 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[12.5px]">
        {record.fields.map((f) => (
          <div key={f.name} className="contents">
            <dt className="text-[var(--quiet)]">{f.name}</dt>
            <dd className="m-0 truncate font-mono text-[12px] text-[var(--body)]">{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function MatchedRow({
  object,
  record,
  busy,
  onSplit,
}: {
  object: string;
  record: Matched;
  busy: boolean;
  onSplit: () => void;
}) {
  const [events, setEvents] = useState<MatchEvent[] | null>(null);
  const [showing, setShowing] = useState(false);
  const toggle = () => {
    const next = !showing;
    setShowing(next);
    if (next)
      api<{ events: MatchEvent[] }>(
        `/api/matches/${encodeURIComponent(object)}/history/${encodeURIComponent(record.id)}`,
      )
        .then((out) => setEvents(out.events))
        .catch(() => setEvents([]));
  };
  const labels = Array.from(new Set(record.members.map((m) => m.label)));
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="m-0 min-w-0 flex-1 text-[13px]">
          <strong className="font-semibold text-[var(--ink)]">{record.name}</strong>{" "}
          <span className="text-[var(--quiet)]">
            from {labels.join(", ")}
          </span>
        </p>
        <Button size="xs" variant="ghost" aria-expanded={showing} onClick={toggle}>
          <History strokeWidth={1.5} aria-hidden="true" />
          History
          <ChevronDown strokeWidth={1.5} aria-hidden="true" className={showing ? "rotate-180" : ""} />
        </Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={onSplit}>
          <Split strokeWidth={1.5} aria-hidden="true" />
          Split
        </Button>
      </div>
      {showing && (
        <ol className="m-0 flex list-none flex-col gap-1 border-l border-[var(--line)] pl-3 text-[12.5px] text-[var(--body)]">
          {events === null && <li className="text-[var(--quiet)]">Loading…</li>}
          {events?.length === 0 && <li className="text-[var(--quiet)]">No history yet.</li>}
          {events?.map((e) => (
            <li key={e.id}>
              <span className="text-[var(--ink)]">
                {e.kind === "merge" ? "Matched" : e.kind === "split" ? "Split" : "Kept apart"}
              </span>{" "}
              {e.actor === "auto" ? "on its own" : "by you"},{" "}
              <time dateTime={new Date(e.at).toISOString()}>
                {new Date(e.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
              </time>
              {e.reason ? `. ${e.reason}` : ""}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

const ANY = "__any";

function Settings({
  review,
  busy,
  onSave,
}: {
  review: Review;
  busy: boolean;
  onSave: (body: unknown, message: string) => void;
}) {
  const label = (source: string) =>
    review.sources.find((s) => s.source === source)?.label ?? "Removed source";
  return (
    <details className="group rounded-[var(--radius)] border border-[var(--line)] px-3 py-2">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-semibold text-[var(--ink)]">
        How matches work
        <ChevronDown size={15} strokeWidth={1.5} aria-hidden="true" className="group-open:rotate-180" />
      </summary>
      <div className="mt-3 flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <Switch
            id="mr-auto"
            checked={review.auto}
            disabled={busy}
            onCheckedChange={(on) =>
              onSave(
                { auto: on },
                on ? "Records with the same domain or CRM id now match on their own." : "Every match waits for you again.",
              )
            }
          />
          <label htmlFor="mr-auto" className="text-[13px] text-[var(--body)]">
            <span className="block font-medium text-[var(--ink)]">Match same domain or CRM id on their own</span>
            Names that only look alike always wait for you.
          </label>
        </div>
        {review.fields.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-[13px] text-[var(--body)]">
              <span className="block font-medium text-[var(--ink)]">Which source wins each field</span>
              When sources disagree, apps read this one. Otherwise the map record wins, then lists in the order you connected them.
            </p>
            <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
              {review.fields.map((field) => (
                <li key={field} className="flex items-center justify-between gap-3">
                  <span className="truncate font-mono text-[12.5px] text-[var(--body)]">{field}</span>
                  <Select
                    value={review.precedence[field] ?? ANY}
                    disabled={busy}
                    onValueChange={(v) =>
                      onSave(
                        { precedence: { [field]: v === ANY ? null : v } },
                        v === ANY ? `${field} follows the usual order.` : `${label(v)} now wins ${field}.`,
                      )
                    }
                  >
                    <SelectTrigger aria-label={`Source that wins ${field}`} className="w-48">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ANY}>Usual order</SelectItem>
                      {review.sources.map((s) => (
                        <SelectItem key={s.source} value={s.source}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}
