import { useState } from "react";
import type { Guest } from "./types";
import { api } from "./api";
import { Bell } from "lucide-react";
import "./reminders.css";

export function GuestReminder({
  token,
  guest,
  refresh,
}: {
  token: string;
  guest: Guest;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = guest.reminders;
  if (!r?.planned) return null;

  const choose = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/guest/${encodeURIComponent(token)}/reminders/consent`, {
        allow,
      });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  };

  if (r.allowed === null) {
    return (
      <section className="grem-box" aria-label="Reminders">
        <p>
          <Bell size={14} aria-hidden="true" /> May the organizer show
          reminders on this page while work is open? Nothing is sent by email
          or message.
        </p>
        <div className="grem-actions">
          <button
            type="button"
            className="gv-btn is-primary"
            disabled={busy}
            onClick={() => void choose(true)}
          >
            Allow reminders
          </button>
          <button
            type="button"
            className="gv-btn"
            disabled={busy}
            onClick={() => void choose(false)}
          >
            Don't allow
          </button>
        </div>
        {error && <p className="grem-error">{error}</p>}
      </section>
    );
  }

  if (r.allowed === false) {
    return (
      <p className="grem-off">
        Reminders are off for you.{" "}
        <button
          type="button"
          className="grem-link"
          disabled={busy}
          onClick={() => void choose(true)}
        >
          Turn reminders on
        </button>
        {error && <span className="grem-error"> {error}</span>}
      </p>
    );
  }

  return (
    <section
      className={"grem-box" + (r.shown ? " is-shown" : "")}
      aria-label="Reminders"
    >
      {r.shown && r.message ? (
        <>
          <p className="grem-title">
            {r.fallback ? "Fallback reminder" : "Reminder"}
          </p>
          <p className="grem-message">{r.message}</p>
          {r.fallback && (
            <p className="grem-note">
              The organizer set you as the fallback contact for this work.
            </p>
          )}
        </>
      ) : r.quiet ? (
        <p>
          <Bell size={14} aria-hidden="true" /> Reminders are on. Quiet hours
          are active, so reminders wait until quiet hours end.
        </p>
      ) : (
        <p>
          <Bell size={14} aria-hidden="true" /> Reminders are on for this page.
        </p>
      )}
      <button
        type="button"
        className="grem-link"
        disabled={busy}
        onClick={() => void choose(false)}
      >
        Turn off reminders
      </button>
      {error && <p className="grem-error">{error}</p>}
    </section>
  );
}
