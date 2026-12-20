import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  Check,
  CircleAlert,
  CircleCheck,
  Clock,
  Link2Off,
  LoaderCircle,
  Printer,
  RotateCcw,
  Search,
  UserCheck,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "./api";
import { BrandMark, MadeWith, madeWith, pageBrand } from "./brand";
import type { Guest, Item } from "./types";
import { GuestReminder } from "./GuestReminder";
import { GuestForward } from "./GuestForward";
import { GuestRecord } from "./GuestRecord";
import { RunYourOwn } from "./RunYourOwn";
import "./guest.css";

const TokenContext = createContext("");
const useGuestPath = () =>
  `/api/guest/${encodeURIComponent(useContext(TokenContext))}`;

type Load =
  | { state: "loading" }
  | { state: "ready"; guest: Guest }
  | { state: "error"; status: number; message: string };

function statusOf(e: unknown): number {
  if (e && typeof e === "object" && "status" in e) {
    const s = (e as { status: unknown }).status;
    if (typeof s === "number") return s;
  }
  return 0;
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "Something went wrong.";
}

function Mark() {
  return (
    <svg className="gv-mark" viewBox="0 0 36 36" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M2 2h32v6L23 18l11 10v6H2v-6l11-10L2 8Zm8 5 8 7 8-7ZM10 29h16l-8-7Z"
      />
    </svg>
  );
}

const dueFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function useOnline() {
  const [online, setOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine !== false,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

function timeLeft(
  deadline: number,
  now: number,
): { text: string; urgent: boolean; past: boolean } {
  const ms = deadline - now;
  if (ms <= 0) return { text: "Past due", urgent: true, past: true };
  const min = Math.floor(ms / 60000);
  if (min < 60)
    return { text: `${Math.max(1, min)} min left`, urgent: true, past: false };
  const h = Math.floor(min / 60);
  if (h < 48) return { text: `${h} h left`, urgent: h < 6, past: false };
  return {
    text: `${Math.floor(h / 24)} days left`,
    urgent: false,
    past: false,
  };
}

function Due({ deadline }: { deadline: number }) {
  const now = useNow();
  const left = timeLeft(deadline, now);
  return (
    <p className={"gv-due" + (left.urgent ? " is-urgent" : "")}>
      <Clock aria-hidden="true" />
      <span>
        <time dateTime={new Date(deadline).toISOString()}>
          Due {dueFmt.format(deadline)}
        </time>
        <span className="gv-due-left">{left.text}</span>
      </span>
    </p>
  );
}

const KIND_LABEL: Record<Guest["kind"], string> = {
  review: "Review",
  checkin: "Check-in",
  awards: "Award",
};

function Top({ guest }: { guest?: Guest }) {
  const brand = pageBrand();
  return (
    <header className="gv-top">
      {brand ? (
        <BrandMark brand={brand} size={22} />
      ) : (
        <span className="gv-brand">
          <Mark />
          Untl
        </span>
      )}
      {guest && !guest.closed ? <Due deadline={guest.deadline} /> : null}
    </header>
  );
}

function Progress({
  done,
  total,
  noun,
}: {
  done: number;
  total: number;
  noun: string;
}) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div className="gv-progress">
      <div className="gv-progress-text">
        <span>
          <strong>{done}</strong> of {total} {noun}
        </span>
        <span className="gv-quiet">{pct}%</span>
      </div>
      <div
        className="gv-bar"
        role="progressbar"
        aria-label={`${done} of ${total} ${noun}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Intro({ guest, children }: { guest: Guest; children?: ReactNode }) {
  return (
    <div className="gv-intro">
      <p className="gv-kicker">
        {KIND_LABEL[guest.kind]} <span aria-hidden="true">/</span> {guest.name}
      </p>
      <h1>{guest.title}</h1>
      {children}
    </div>
  );
}

function Notice({
  tone,
  icon,
  title,
  children,
  action,
}: {
  tone: "quiet" | "done" | "alert";
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section
      className={`gv-notice is-${tone}`}
      aria-labelledby="gv-notice-title"
    >
      <span className="gv-notice-icon">{icon}</span>
      <h1 id="gv-notice-title">{title}</h1>
      {children ? <div className="gv-notice-body">{children}</div> : null}
      {action ? <div className="gv-notice-action">{action}</div> : null}
    </section>
  );
}

/* ---------- Review ---------- */

function Review({
  guest,
  onGuest,
  onFatal,
}: {
  guest: Guest;
  onGuest: (g: Guest) => void;
  onFatal: (status: number, message: string) => void;
}) {
  const path = useGuestPath();
  const [currentId, setCurrentId] = useState<string | null>(
    guest.items[0]?.id ?? null,
  );
  const [scores, setScores] = useState<Record<string, (number | null)[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const cardRef = useRef<HTMLHeadingElement>(null);

  const current = guest.items.find((i) => i.id === currentId) ?? guest.items[0];
  const currentIdRef = useRef<string | null>(current?.id ?? null);
  currentIdRef.current = current?.id ?? null;
  const rubric = guest.rubric;
  const values = current ? (scores[current.id] ?? rubric.map(() => null)) : [];
  const filled = values.filter((v) => v !== null).length;
  const ready = !!current && filled === rubric.length;

  const setScore = (i: number, n: number) => {
    if (!current) return;
    setError(null);
    setSaved(null);
    setScores((prev) => {
      const next = (prev[current.id] ?? rubric.map(() => null)).slice();
      next[i] = n;
      return { ...prev, [current.id]: next };
    });
  };

  const goTo = (id: string) => {
    setCurrentId(id);
    setError(null);
    setSaved(null);
    window.requestAnimationFrame(() => {
      cardRef.current?.focus();
      cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  };

  const finishSaved = (
    next: Guest,
    itemId: string,
    title: string,
    pos: number,
  ) => {
    onGuest(next);
    if (currentIdRef.current !== itemId) return;
    setSaved(title);
    setScores((prev) => {
      const copy = { ...prev };
      delete copy[itemId];
      return copy;
    });
    const after = guest.items.slice(pos + 1).concat(guest.items.slice(0, pos));
    const nextItem =
      after.find((i) => next.items.some((n) => n.id === i.id)) ??
      next.items[0];
    setCurrentId(nextItem?.id ?? null);
    if (nextItem)
      window.requestAnimationFrame(() => cardRef.current?.focus());
  };

  const submit = async () => {
    if (!current || !ready || busy) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    const submittedId = current.id;
    const title = current.title;
    const pos = guest.items.findIndex((i) => i.id === submittedId);
    try {
      const next = await api<Guest>(path, {
        itemId: submittedId,
        scores: values as number[],
      });
      finishSaved(next, submittedId, title, pos);
    } catch (e) {
      const s = statusOf(e);
      if (s === 409) {
        try {
          const latest = await api<Guest>(path);
          if (!latest.items.some((i) => i.id === submittedId))
            finishSaved(latest, submittedId, title, pos);
          else {
            onGuest(latest);
            if (currentIdRef.current === submittedId)
              setError(
                "Another save landed first. Your answer is still here. Try again.",
              );
          }
        } catch (again) {
          const code = statusOf(again);
          if (code === 410 || code === 404) onFatal(code, messageOf(again));
          else if (currentIdRef.current === submittedId)
            setError(
              "Another save landed first. Your answer is still here. Try again.",
            );
        }
      } else if (s === 410 || s === 404) onFatal(s, messageOf(e));
      else if (currentIdRef.current === submittedId) {
        if (s === 0)
          setError(
            "You are offline or the connection dropped. Your scores are still here. Try again when you reconnect.",
          );
        else setError(`${messageOf(e)} Your scores are still here. Try again.`);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!current) {
    return (
      <Notice tone="done" icon={<CircleCheck />} title="Nothing left to score">
        <p>
          Every project assigned to you has scores. You can close this page.
        </p>
      </Notice>
    );
  }

  const others = guest.items.filter((i) => i.id !== current.id);

  return (
    <>
      <Intro guest={guest}>
        <Progress done={guest.done} total={guest.total} noun="scored" />
      </Intro>

      <p className="gv-live" aria-live="polite">
        {saved ? (
          <>
            <Check aria-hidden="true" /> Scores saved for {saved}
          </>
        ) : null}
      </p>

      <article className="gv-card" aria-labelledby="gv-item-title">
        <div className="gv-card-head">
          {current.team ? <p className="gv-team">{current.team}</p> : null}
          <h2 id="gv-item-title" ref={cardRef} tabIndex={-1}>
            {current.title}
          </h2>
          {current.detail ? (
            <p className="gv-detail">{current.detail}</p>
          ) : null}
        </div>

        <div className="gv-rubric">
          {rubric.map((label, i) => (
            <fieldset className="gv-crit" key={`${current.id}-${i}`}>
              <legend>
                <span>{label}</span>
                <span className="gv-quiet">
                  {values[i] ? `${values[i]} of 5` : "Not rated"}
                </span>
              </legend>
              <div className="gv-scale">
                {[1, 2, 3, 4, 5].map((n) => (
                  <label className="gv-pip" key={n}>
                    <input
                      type="radio"
                      name={`gv-${current.id}-${i}`}
                      value={n}
                      checked={values[i] === n}
                      onChange={() => setScore(i, n)}
                      aria-label={`${label}: ${n} of 5`}
                    />
                    <span aria-hidden="true">{n}</span>
                  </label>
                ))}
              </div>
              <div className="gv-ends" aria-hidden="true">
                <span>Weak</span>
                <span>Strong</span>
              </div>
            </fieldset>
          ))}
        </div>
      </article>

      {others.length > 0 ? (
        <nav className="gv-queue" aria-label="Other projects to score">
          <h3>Still to score</h3>
          <ul>
            {others.map((i) => {
              const partial = (scores[i.id] ?? []).some((v) => v !== null);
              return (
                <li key={i.id}>
                  <button type="button" onClick={() => goTo(i.id)}>
                    <span className="gv-queue-text">
                      <span className="gv-queue-title">{i.title}</span>
                      {i.team ? (
                        <span className="gv-quiet">{i.team}</span>
                      ) : null}
                    </span>
                    {partial ? (
                      <span className="gv-tag">In progress</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}

      <div className="gv-dock">
        {error ? (
          <p className="gv-error" role="alert">
            <CircleAlert aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <div className="gv-dock-row">
          <span className="gv-quiet" aria-live="polite">
            {filled} of {rubric.length} rated
          </span>
          <button
            type="button"
            className="gv-btn is-primary"
            onClick={submit}
            disabled={!ready || busy}
            aria-disabled={!ready || busy}
          >
            {busy ? (
              <LoaderCircle className="gv-spin" aria-hidden="true" />
            ) : (
              <Check aria-hidden="true" />
            )}
            {busy
              ? "Saving"
              : error
                ? "Try again"
                : others.length === 0
                  ? "Submit final scores"
                  : "Submit scores"}
          </button>
        </div>
      </div>
    </>
  );
}

/* ---------- Check-in ---------- */

type Recent = { id: string; title: string; team: string; at: number };

function norm(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").trim();
}

function Checkin({
  token,
  guest,
  onGuest,
  onFatal,
}: {
  token: string;
  guest: Guest;
  onGuest: (g: Guest) => void;
  onFatal: (status: number, message: string) => void;
}) {
  const path = useGuestPath();
  const [q, setQ] = useState("");
  const [pending, setPending] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<Recent[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const sheetId = useId();

  const list = useMemo(() => {
    const needle = norm(q);
    const sorted = guest.items
      .slice()
      .sort((a, b) => a.title.localeCompare(b.title));
    if (!needle) return sorted;
    return sorted.filter((i) =>
      norm(`${i.title} ${i.team} ${i.detail}`).includes(needle),
    );
  }, [guest.items, q]);

  useEffect(() => {
    if (pending) confirmRef.current?.focus();
  }, [pending]);

  const close = useCallback(() => {
    if (busy) return;
    setPending(null);
    setError(null);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, [busy]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, close]);

  const confirm = async () => {
    const item = pending;
    if (!item || busy) return;
    setBusy(true);
    setError(null);
    const finish = (next: Guest) => {
      setRecent((r) =>
        [
          {
            id: item.id,
            title: item.title,
            team: item.team,
            at: Date.now(),
          },
          ...r,
        ].slice(0, 5),
      );
      setPending(null);
      setQ("");
      onGuest(next);
      window.requestAnimationFrame(() => searchRef.current?.focus());
    };
    try {
      const next = await api<Guest>(path, {
        itemId: item.id,
        scores: [],
      });
      finish(next);
    } catch (e) {
      const s = statusOf(e);
      if (s === 409) {
        try {
          const latest = await api<Guest>(path);
          if (!latest.items.some((i) => i.id === item.id)) finish(latest);
          else {
            onGuest(latest);
            setError(
              "Another save landed first. Your answer is still here. Try again.",
            );
          }
        } catch (again) {
          const code = statusOf(again);
          if (code === 410 || code === 404) onFatal(code, messageOf(again));
          else
            setError(
              "Another save landed first. Your answer is still here. Try again.",
            );
        }
      } else if (s === 410 || s === 404) onFatal(s, messageOf(e));
      else if (s === 0)
        setError(
          "You are offline or the connection dropped. This check-in is still here. Try again when you reconnect.",
        );
      else setError(`${messageOf(e)} This check-in is still here. Try again.`);
    } finally {
      setBusy(false);
    }
  };

  const last = recent[0];

  return (
    <>
      <Intro guest={guest}>
        <Progress done={guest.done} total={guest.total} noun="checked in" />
      </Intro>

      <GuestForward token={token} guest={guest} onGuest={onGuest} />

      <p className="gv-live" aria-live="polite">
        {last ? (
          <>
            <Check aria-hidden="true" /> {last.title} is checked in
          </>
        ) : null}
      </p>

      <div className="gv-search">
        <Search aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          inputMode="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Search by project or team"
          aria-label="Search by project or team"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {q ? (
          <button
            type="button"
            className="gv-clear"
            onClick={() => setQ("")}
            aria-label="Clear search"
          >
            <X aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {guest.items.length === 0 ? (
        <Notice
          tone="done"
          icon={<CircleCheck />}
          title="Everyone is checked in"
        >
          <p>There is nobody left on the list.</p>
        </Notice>
      ) : list.length === 0 ? (
        <div className="gv-empty" role="status">
          <p>No match for "{q}"</p>
          <p className="gv-quiet">
            They may already be checked in, or the name is spelled another way.
          </p>
          <button type="button" className="gv-btn" onClick={() => setQ("")}>
            Show everyone
          </button>
        </div>
      ) : (
        <ul className="gv-list" aria-label={`${list.length} not checked in`}>
          {list.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                className="gv-row"
                onClick={() => {
                  setError(null);
                  setPending(i);
                }}
                aria-haspopup="dialog"
                aria-controls={sheetId}
              >
                <span className="gv-row-text">
                  <span className="gv-row-title">{i.title}</span>
                  {i.team || i.detail ? (
                    <span className="gv-quiet">
                      {[i.team, i.detail].filter(Boolean).join(", ")}
                    </span>
                  ) : null}
                </span>
                <span className="gv-row-go">
                  <UserCheck aria-hidden="true" />
                  Check in
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {recent.length > 0 ? (
        <section className="gv-recent" aria-label="Checked in on this device">
          <h3>You checked in</h3>
          <ul>
            {recent.map((r) => (
              <li key={`${r.id}-${r.at}`}>
                <CircleCheck aria-hidden="true" />
                <span className="gv-row-title">{r.title}</span>
                <time
                  className="gv-quiet"
                  dateTime={new Date(r.at).toISOString()}
                >
                  {new Date(r.at).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {pending ? (
        <div className="gv-scrim" onClick={close}>
          <div
            id={sheetId}
            className="gv-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${sheetId}-t`}
            onClick={(e) => e.stopPropagation()}
          >
            <p className="gv-kicker">Confirm check-in</p>
            <h2 id={`${sheetId}-t`}>{pending.title}</h2>
            {pending.team || pending.detail ? (
              <p className="gv-detail">
                {[pending.team, pending.detail].filter(Boolean).join(", ")}
              </p>
            ) : null}
            <p className="gv-quiet gv-sheet-note">
              This marks them present for all staff. The first check-in counts.
            </p>
            {error ? (
              <p className="gv-error" role="alert">
                <CircleAlert aria-hidden="true" />
                {error}
              </p>
            ) : null}
            <div className="gv-sheet-actions">
              <button
                type="button"
                className="gv-btn"
                onClick={close}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                ref={confirmRef}
                type="button"
                className="gv-btn is-primary"
                onClick={confirm}
                disabled={busy}
              >
                {busy ? (
                  <LoaderCircle className="gv-spin" aria-hidden="true" />
                ) : (
                  <UserCheck aria-hidden="true" />
                )}
                {busy ? "Checking in" : error ? "Try again" : "Check in"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/* ---------- Awards ---------- */

function Certificate({ title, item }: { title: string; item: Item }) {
  const recipient = item.team || item.title;
  return (
    <article className="gv-cert" aria-label={`Certificate for ${recipient}`}>
      <div className="gv-cert-frame">
        <div className="gv-cert-top">
          <span className="gv-cert-seal" aria-hidden="true">
            <Mark />
          </span>
          <span className="gv-cert-event">{title}</span>
        </div>
        <p className="gv-cert-kicker">Certificate of award</p>
        {item.detail ? <p className="gv-cert-award">{item.detail}</p> : null}
        <p className="gv-cert-to">Presented to</p>
        <h2 className="gv-cert-name">{recipient}</h2>
        {item.team && item.title ? (
          <p className="gv-cert-for">for {item.title}</p>
        ) : null}
        <div className="gv-cert-foot">
          <span>
            <span className="gv-cert-label">Issued with</span>
            Untl
          </span>
          <span>
            <span className="gv-cert-label">Event</span>
            {title}
          </span>
        </div>
      </div>
    </article>
  );
}

function Awards({
  guest,
  kept,
  onGuest,
  onFatal,
}: {
  guest: Guest;
  kept: Item | null;
  onGuest: (g: Guest) => void;
  onFatal: (status: number, message: string) => void;
}) {
  const path = useGuestPath();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const item = guest.items[0] ?? kept;
  const accepted = guest.closed;

  const accept = async () => {
    if (!item || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api<Guest>(path, {
        itemId: item.id,
        scores: [],
      });
      onGuest(next);
    } catch (e) {
      const s = statusOf(e);
      if (s === 409) {
        try {
          const latest = await api<Guest>(path);
          onGuest(latest);
          if (!latest.closed)
            setError(
              "Another save landed first. Your answer is still here. Try again.",
            );
        } catch (again) {
          const code = statusOf(again);
          if (code === 410 || code === 404) onFatal(code, messageOf(again));
          else
            setError(
              "Another save landed first. Your answer is still here. Try again.",
            );
        }
      } else if (s === 410 || s === 404) onFatal(s, messageOf(e));
      else if (s === 0)
        setError(
          "You are offline or the connection dropped. Try accepting again when you reconnect.",
        );
      else setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  if (!item) {
    return (
      <Notice tone="done" icon={<CircleCheck />} title="Award accepted">
        <p>
          Thank you. The organizer has your acknowledgment. You can close this
          page.
        </p>
      </Notice>
    );
  }

  return (
    <>
      <div className="gv-intro gv-noprint">
        <p className="gv-kicker">
          Award <span aria-hidden="true">/</span> {guest.name}
        </p>
        <h1>{accepted ? "Award accepted" : "You have an award"}</h1>
        <p className="gv-lede">
          {accepted
            ? "Thank you. The organizer has your acknowledgment. Print or save your certificate below."
            : "Print or save your certificate, then accept the award so the organizer knows you received it."}
        </p>
      </div>

      <Certificate title={guest.title} item={item} />

      <div className="gv-dock gv-noprint">
        {error ? (
          <p className="gv-error" role="alert">
            <CircleAlert aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <div className="gv-dock-row">
          <button
            type="button"
            className={"gv-btn" + (accepted ? " is-primary" : "")}
            onClick={() => window.print()}
          >
            <Printer aria-hidden="true" />
            Print certificate
          </button>
          {accepted ? (
            <span className="gv-accepted" role="status">
              <CircleCheck aria-hidden="true" />
              Accepted
            </span>
          ) : (
            <button
              type="button"
              className="gv-btn is-primary"
              onClick={accept}
              disabled={busy}
            >
              {busy ? (
                <LoaderCircle className="gv-spin" aria-hidden="true" />
              ) : (
                <Check aria-hidden="true" />
              )}
              {busy ? "Accepting" : error ? "Try again" : "Accept award"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/* ---------- Shell ---------- */

function Done({ token, guest }: { token: string; guest: Guest }) {
  const finished = guest.total > 0 && guest.done >= guest.total;
  return (
    <>
      {guest.kind === "checkin" ? (
        <Notice tone="done" icon={<CircleCheck />} title="Check-in is closed">
          <p>
            {guest.done} of {guest.total} checked in. Thanks for helping,{" "}
            {guest.name}. You can close this page.
          </p>
        </Notice>
      ) : (
        <Notice
          tone="done"
          icon={<CircleCheck />}
          title={finished ? `All done, ${guest.name}` : "This review is closed"}
        >
          <p>
            {finished
              ? `Your scores for ${guest.total} ${guest.total === 1 ? "project are" : "projects are"} in. Thank you for reviewing ${guest.title}.`
              : `The organizer closed ${guest.title}. You scored ${guest.done} of ${guest.total}. Nothing else is needed from you.`}
          </p>
          <p className="gv-quiet">You can close this page.</p>
        </Notice>
      )}
      {finished && (
        <>
          <GuestRecord token={token} guest={guest} />
          <RunYourOwn token={token} guest={guest} />
        </>
      )}
    </>
  );
}

export default function GuestView({ token }: { token: string }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [kept, setKept] = useState<Item | null>(null);
  const online = useOnline();

  const fetchGuest = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      const g = await api<Guest>(`/api/guest/${encodeURIComponent(token)}`);
      if (g.kind === "awards" && g.items[0]) setKept(g.items[0]);
      setLoad({ state: "ready", guest: g });
    } catch (e) {
      setLoad({ state: "error", status: statusOf(e), message: messageOf(e) });
    }
  }, [token]);

  useEffect(() => {
    void fetchGuest();
  }, [fetchGuest]);

  useEffect(() => {
    if (load.state === "ready")
      document.title = `${load.guest.title} | ${pageBrand()?.name ?? "Untl"}`;
  }, [load]);

  const onGuest = useCallback((g: Guest) => {
    if (g.kind === "awards" && g.items[0]) setKept(g.items[0]);
    setLoad({ state: "ready", guest: g });
  }, []);

  const onFatal = useCallback((status: number, message: string) => {
    setLoad({ state: "error", status, message });
  }, []);

  let body: ReactNode;
  if (load.state === "loading") {
    body = (
      <div className="gv-skeleton" aria-busy="true" aria-live="polite">
        <p className="gv-loading-text">
          <LoaderCircle className="gv-spin" aria-hidden="true" />
          Opening your link…
        </p>
        <i style={{ width: "28%" }} />
        <i className="is-big" style={{ width: "72%" }} />
        <i style={{ width: "100%" }} />
        <i className="is-block" />
      </div>
    );
  } else if (load.state === "error") {
    if (load.status === 410) {
      body = (
        <Notice tone="quiet" icon={<Link2Off />} title="This link has closed">
          <p>
            The organizer closed this run, or replaced your link. Your earlier
            work is saved.
          </p>
          <p className="gv-quiet">
            If you still have work to do, ask the organizer for a new link.
          </p>
        </Notice>
      );
    } else if (load.status === 404) {
      body = (
        <Notice
          tone="quiet"
          icon={<Link2Off />}
          title="We can't find this link"
        >
          <p>
            Check that you opened the whole link from your message. Links are
            personal, so each person has their own.
          </p>
        </Notice>
      );
    } else {
      body = (
        <Notice
          tone="alert"
          icon={<CircleAlert />}
          title="Your link didn't load"
          action={
            <button
              type="button"
              className="gv-btn is-primary"
              onClick={() => void fetchGuest()}
            >
              <RotateCcw aria-hidden="true" />
              Try again
            </button>
          }
        >
          <p>
            {load.status === 0
              ? online
                ? "Check your connection, then try again."
                : "You are offline. Reconnect, then try again."
              : load.message}
          </p>
        </Notice>
      );
    }
  } else {
    const g = load.guest;
    if (g.kind === "awards") {
      body = (
        <Awards guest={g} kept={kept} onGuest={onGuest} onFatal={onFatal} />
      );
    } else if (g.closed) {
      body = <Done token={token} guest={g} />;
    } else if (g.kind === "checkin") {
      body = (
        <Checkin
          token={token}
          guest={g}
          onGuest={onGuest}
          onFatal={onFatal}
        />
      );
    } else {
      body = (
        <Review key={token} guest={g} onGuest={onGuest} onFatal={onFatal} />
      );
    }
  }

  const guest = load.state === "ready" ? load.guest : undefined;
  const wide = guest?.kind === "awards";
  useEffect(() => {
    document.body.classList.add("gv-open");
    return () => document.body.classList.remove("gv-open");
  }, []);

  return (
    <TokenContext.Provider value={token}>
      <div className={"gv" + (wide ? " is-wide" : "")}>
        <div className="gv-page">
          <Top guest={guest && guest.kind !== "awards" ? guest : undefined} />
          {!online ? (
            <p className="gv-offline" role="status">
              <WifiOff aria-hidden="true" />
              You are offline. Your work stays on this page; saves will work
              when you reconnect.
            </p>
          ) : null}
          <main className="gv-main">
            {load.state === "ready" && (
              <GuestReminder
                token={token}
                guest={load.guest}
                refresh={fetchGuest}
              />
            )}
            {body}
          </main>
          <footer className="gv-foot gv-noprint">
            <span>Personal link for one person. Please do not share it.</span>
            {madeWith() === true ? <MadeWith /> : null}
          </footer>
        </div>
      </div>
    </TokenContext.Provider>
  );
}
