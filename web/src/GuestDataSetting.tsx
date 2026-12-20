import { useEffect, useState } from "react";
import { Database } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "./api";
import type { AppRun } from "./v2types";
import "./guest-data-setting.css";

type Setting = {
  enabled: boolean;
  table: string;
  field: string;
  sources: string[];
  tables: { name: string; columns: string[] }[];
  allSources: { id: string; label: string }[];
  rule: string;
};
type Draft = { enabled: boolean; table: string; sources: string[] };

function draftOf(s: Setting): Draft {
  return {
    enabled: s.enabled,
    table: s.table || (s.tables.length === 1 ? s.tables[0].name : ""),
    sources: s.enabled ? s.sources : s.allSources.map((x) => x.id),
  };
}
function same(a: Draft, b: Draft) {
  if (!a.enabled && !b.enabled) return true;
  return (
    a.enabled === b.enabled &&
    a.table === b.table &&
    a.sources.join() === b.sources.join()
  );
}

// Owner side of "bring your own data": lets people who sign in on the app's
// own address connect their CSV, Sheet, database or CRM. Their rows land in
// one table under the app's row rule, so each person sees only their rows.
export function GuestDataSetting({ app }: { app: AppRun }) {
  const [saved, setSaved] = useState<Setting | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    let live = true;
    api<Setting>("/api/apps/" + app.id + "/guest-data")
      .then((s) => {
        if (!live) return;
        setSaved(s);
        setDraft(draftOf(s));
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [app.id]);
  if (!saved || !draft) {
    return error ? (
      <section className="gds" aria-label="Prospect data">
        <p role="alert">{error}</p>
      </section>
    ) : null;
  }
  const dirty = !same(draft, draftOf(saved));
  const byEmail = saved.rule.endsWith("matches their email.");
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const body = draft.enabled
        ? { enabled: true, table: draft.table, sources: draft.sources }
        : { enabled: false };
      const next = await api<Setting>("/api/apps/" + app.id + "/guest-data", body);
      setSaved(next);
      setDraft(draftOf(next));
      setNote(
        next.enabled
          ? "Saved. People who sign in now see a Connect your data block."
          : "Saved. New connections are off. Existing ones stay until the app ends or the person disconnects.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const toggle = (id: string, on: boolean) =>
    setDraft({
      ...draft,
      sources: saved.allSources
        .map((s) => s.id)
        .filter((s) => (s === id ? on : draft.sources.includes(s))),
    });
  return (
    <section className="gds" aria-labelledby="gds-title">
      <div className="gds-head">
        <Database size={16} aria-hidden="true" />
        <label htmlFor="gds-on" id="gds-title">
          Prospects may connect their own data
        </label>
        <Switch
          id="gds-on"
          checked={draft.enabled}
          disabled={busy}
          onCheckedChange={(on) => {
            setNote("");
            setDraft({ ...draft, enabled: on });
          }}
        />
      </div>
      <p>
        Each person who signs in can bring rows from their own CSV, Sheet,
        database or CRM. They see only their own rows. Passwords and keys are
        encrypted and deleted when the app ends.
      </p>
      {draft.enabled && (
        <div className="gds-form">
          {!byEmail && (
            <p className="gds-warn" role="note">
              {saved.rule} Set the row rule to each person by their email
              first.
            </p>
          )}
          <div className="gds-field">
            <span id="gds-table">Rows go to</span>
            {saved.tables.length ? (
              <Select
                value={draft.table}
                onValueChange={(table) => setDraft({ ...draft, table })}
                disabled={busy}
              >
                <SelectTrigger aria-labelledby="gds-table" className="w-56">
                  <SelectValue placeholder="Choose a table" />
                </SelectTrigger>
                <SelectContent>
                  {saved.tables.map((t) => (
                    <SelectItem key={t.name} value={t.name}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <small>This app has no table of its own yet.</small>
            )}
          </div>
          <fieldset className="gds-field">
            <legend>Sources they can use</legend>
            <div className="gds-sources">
              {saved.allSources.map((s) => (
                <label key={s.id}>
                  <Checkbox
                    checked={draft.sources.includes(s.id)}
                    disabled={busy}
                    onCheckedChange={(on) => toggle(s.id, on === true)}
                  />
                  {s.label}
                </label>
              ))}
            </div>
          </fieldset>
          {byEmail && <small className="gds-rule">{saved.rule}</small>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {note && <p role="status">{note}</p>}
      {dirty && (
        <div className="site-buttons">
          <button
            type="button"
            className="u-primary"
            disabled={
              busy ||
              (draft.enabled && (!draft.table || !draft.sources.length))
            }
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save data setting"}
          </button>
          <button
            type="button"
            className="studio-tool"
            disabled={busy}
            onClick={() => {
              setError("");
              setDraft(draftOf(saved));
            }}
          >
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}
