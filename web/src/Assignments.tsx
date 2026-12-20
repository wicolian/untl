import { Select } from "@/ui/Select";
import { CustomDomain } from "./CustomDomain";
import { EmbedSnippet } from "./Embed";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Download,
  Link2,
  Plus,
  Square,
  UserCheck,
  Users,
} from "lucide-react";
import { api, ApiError } from "./api";
import { plural } from "./plural";
import type {
  AppRun,
  DataRow,
  Dataset,
  Selection,
  SharedState,
  WorkspaceData,
} from "./v2types";
import "./assignments.css";
import { parseLocalInput } from "./time";
import { copyText } from "./clipboard";

type Assignment = {
  member: string;
  label: string;
  rows: string[];
  fields: string[];
  deadline: number;
};
export type AccessPlan = { sourceId: string; assignments: Assignment[] };
type Draft = Omit<Assignment, "deadline"> & { until: string | null };
type Slot = Pick<Assignment, "label" | "member" | "deadline"> & {
  id: string;
  version: number;
  revoked: boolean;
  state: SharedState;
};

const memberId = /^[a-f0-9]{64}$/;
const verify =
  "Ask each person to copy their Account ID from their signed-in Untl workspace. Verify it with them over a trusted channel.";
const blank = (): Draft => ({
  label: "",
  member: "",
  rows: [],
  fields: [],
  until: null,
});
const local = (ms: number) =>
  Number.isFinite(ms)
    ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
    : "";
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const toggled = (list: string[], item: string) =>
  list.includes(item) ? list.filter((v) => v !== item) : [...list, item];

function keyValue(value: DataRow[string]) {
  if (value == null || !String(value).trim()) return null;
  return String(value);
}

function primaryKey(value: DataRow[string]) {
  return typeof value === "string"
    ? [...value].length <= 256
    : Number.isSafeInteger(value);
}

function rowIndex(dataset: Dataset) {
  const index = new Map<string, DataRow>();
  for (const row of dataset.rows) {
    const key = keyValue(row[dataset.key]);
    if (key === null || index.has(key)) return null;
    index.set(key, row);
  }
  return index;
}

// Keep the deadline indicators current even when no one is editing.
function useClock(deadlines: number[]) {
  const [now, setNow] = useState(Date.now);
  const next = Math.min(...deadlines.filter((end) => end > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2147483647, Math.max(0, next - Date.now() + 1)),
    );
    return () => clearTimeout(timer);
  }, [next, now]);
  return Math.max(Date.now(), now);
}

function AccountInput({
  value,
  change,
  error,
}: {
  value: string;
  change: (value: string) => void;
  error?: string;
}) {
  return (
    <label>
      Account ID
      <input
        className="assign-id"
        value={value}
        autoComplete="off"
        spellCheck={false}
        placeholder="Paste the 64-character ID"
        aria-invalid={!!error}
        onChange={(event) => change(event.target.value.trim())}
      />
      {error && <span className="assign-error">{error}</span>}
    </label>
  );
}

function EndTime({
  value,
  deadline,
  change,
  now,
}: {
  value: string | null;
  deadline: number;
  change: (value: string | null) => void;
  now: number;
}) {
  const valid =
    value === null ||
    (parseLocalInput(value) > now && parseLocalInput(value) <= deadline);
  return (
    <div>
      <div className="assign-row">
        {value === null ? (
          <>
            <span>
              Until the app closes
              {Number.isFinite(deadline) && " on " + date(deadline)}
            </span>
            <button
              type="button"
              className="u-link"
              onClick={() => change(local(deadline))}
            >
              End earlier
            </button>
          </>
        ) : (
          <>
            <label>
              End access at local time
              <input
                type="datetime-local"
                value={value}
                min={local(now)}
                max={local(deadline)}
                aria-invalid={!valid}
                onChange={(event) => change(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="u-link"
              onClick={() => change(null)}
            >
              Use app end time
            </button>
          </>
        )}
      </div>
      {!valid && (
        <span className="assign-error">
          Choose a future time no later than the app end time.
        </span>
      )}
    </div>
  );
}

function keyText(value: string) {
  return value.trim() !== value || /[\p{Cc}\p{Cf}"]/u.test(value)
    ? JSON.stringify(value)
    : value;
}

function Values({ items }: { items: string[] }) {
  return (
    <div className="assign-values">
      {items.map((item) => (
        <bdi key={item}>{keyText(item)}</bdi>
      ))}
    </div>
  );
}

function RowPicker({
  keys,
  field,
  chosen,
  taken,
  change,
}: {
  keys: string[];
  field: string;
  chosen: string[];
  taken: Map<string, string>;
  change: (keys: string[]) => void;
}) {
  const [query, search] = useState("");
  const [limit, show] = useState(25);
  const matches = keys.filter((key) =>
    key.toLowerCase().includes(query.toLowerCase()),
  );
  const available = matches.filter(
    (key) => !taken.has(key) && !chosen.includes(key),
  );
  return (
    <div className="assign-group">
      <div className="assign-row">
        <strong>
          Rows by {field} ({chosen.length} selected)
        </strong>
        {chosen.length > 0 && (
          <button type="button" className="u-link" onClick={() => change([])}>
            Clear rows
          </button>
        )}
      </div>
      {(keys.length > 6 || query) && (
        <input
          aria-label={"Search rows by " + field}
          type="search"
          placeholder={"Search by " + field}
          value={query}
          onChange={(event) => {
            search(event.target.value);
            show(25);
          }}
        />
      )}
      <div className="assign-keys" role="group" aria-label="Assign rows">
        {matches.slice(0, limit).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={chosen.includes(key)}
            disabled={taken.has(key)}
            onClick={() => change(toggled(chosen, key))}
          >
            {chosen.includes(key) ? (
              <CheckSquare size={15} />
            ) : (
              <Square size={15} />
            )}
            <bdi>{keyText(key)}</bdi>
            {taken.has(key) && <span>Assigned to {taken.get(key)}</span>}
          </button>
        ))}
        {matches.length > limit && (
          <button
            type="button"
            className="u-link"
            onClick={() => show(limit + 25)}
          >
            Show more rows
          </button>
        )}
        {!matches.length && (
          <p>No matching rows. Try another key or clear your search.</p>
        )}
      </div>
      {available.length > 1 && (
        <button
          type="button"
          className="u-link"
          onClick={() => change([...chosen, ...available])}
        >
          Select{" "}
          {plural(available.length, query ? "matching row" : "available row")}
        </button>
      )}
    </div>
  );
}

type Source = {
  dataset: Dataset;
  fields: string[];
  index: ReturnType<typeof rowIndex>;
};

// Preview exactly the directed matches, including paths through other linked rows.
// The primary set is fixed. A cycle must never add another primary row.
function LinkedRows({
  context,
  sources,
  root,
  person,
}: {
  context: WorkspaceData;
  sources: Source[];
  root: Source;
  person: Draft;
}) {
  const others = sources.filter((s) => s !== root);
  if (!others.length) return null;
  const seen = new Map(others.map((s) => [s.dataset.id, new Set<string>()]));
  const queue = person.rows.map((key) => ({ source: root, key }));
  for (const { source, key } of queue) {
    const row = source.index?.get(key);
    if (!row) continue;
    const fields = source === root ? person.fields : source.fields;
    for (const edge of context.edges) {
      if (edge.fromId !== source.dataset.id || !fields.includes(edge.fromField))
        continue;
      const target = others.find((s) => s.dataset.id === edge.toId);
      if (
        !target ||
        target.dataset.key !== edge.toField ||
        !target.fields.includes(edge.toField)
      )
        continue;
      const match = keyValue(row[edge.fromField]);
      const reached = seen.get(edge.toId)!;
      if (match === null || !target.index?.has(match) || reached.has(match))
        continue;
      reached.add(match);
      queue.push({ source: target, key: match });
    }
  }
  return (
    <div className="assign-group">
      <strong>Related records</strong>
      <p>
        Matching rows include all attached fields from each linked source. More
        than one person may see the same related row.
      </p>
      {others.map(({ dataset, fields }) => {
        const keys = [...seen.get(dataset.id)!];
        return (
          <div key={dataset.id}>
            <strong>{dataset.name}</strong>{" "}
            {keys.length ? (
              <>
                {plural(keys.length, "row")} by {dataset.key}
                <Values items={keys} />
                <span>Fields</span>
                <Values items={fields} />
              </>
            ) : (
              "Withheld"
            )}
          </div>
        );
      })}
    </div>
  );
}

export type ShareScope = "anyone" | "workspace" | "assigned";

export function AccessEditor({
  stock,
  context,
  selection,
  deadline,
  initial,
  onChange,
  scope,
  onScope,
  canAssign,
}: {
  stock?: string;
  context: WorkspaceData;
  selection: Selection[];
  deadline: number;
  initial?: AccessPlan;
  onChange: (plan: AccessPlan | null, valid: boolean) => void;
  // Who can open the app: anyone with the link, workspace members, or the
  // people chosen one by one. Assigned needs attached data (canAssign).
  scope?: ShareScope;
  onScope?: (scope: ShareScope) => void;
  canAssign?: boolean;
}) {
  const [ownScope, setOwnScope] = useState<ShareScope>(
    stock || initial ? "assigned" : "anyone",
  );
  const current = scope ?? ownScope;
  const assigned = current === "assigned";
  const changeScope = (next: ShareScope) => {
    if (onScope) onScope(next);
    else setOwnScope(next);
    if (next === "assigned" && !selected) choose(sourceId);
  };
  const fresh = () => ({
    ...blank(),
    fields: stock ? selection[0].fields : [],
  });
  const [people, setPeople] = useState<Draft[]>(() =>
    initial?.assignments.length
      ? initial.assignments.map((assignment) => ({
          label: assignment.label,
          member: assignment.member,
          rows: assignment.rows,
          fields: assignment.fields,
          until:
            assignment.deadline > 0 && assignment.deadline < deadline
              ? local(assignment.deadline)
              : null,
        }))
      : [fresh()],
  );
  const [active, edit] = useState<number | null>(0);
  const [selected, choose] = useState(initial?.sourceId ?? "");
  const sources = useMemo(
    () =>
      selection.flatMap(({ id, fields }) => {
        const dataset = context.datasets.find((d) => d.id === id);
        return dataset
          ? [
              {
                dataset,
                fields,
                index:
                  dataset.key && fields.includes(dataset.key)
                    ? rowIndex(dataset)
                    : null,
              },
            ]
          : [];
      }),
    [context.datasets, selection],
  );
  const choices = sources.filter(
    (s) =>
      s.index?.size &&
      s.dataset.rows.every((row) => primaryKey(row[s.dataset.key])),
  );
  const root = selected
    ? choices.find((source) => source.dataset.id === selected)
    : choices[0];
  const sourceId = root?.dataset.id ?? "";
  const plan = useMemo(
    () => ({
      sourceId,
      assignments: people.map(({ until, label, ...rest }) => ({
        ...rest,
        label: label.trim(),
        deadline: until === null ? deadline : parseLocalInput(until),
      })),
    }),
    [people, sourceId, deadline],
  );
  const now = useClock([deadline, ...plan.assignments.map((p) => p.deadline)]);
  const keys = root?.index ? [...root.index.keys()] : [];
  const owners = new Map<string, string>();
  const issues = plan.assignments.map((p, i) => {
    const other = plan.assignments.filter((item) => item !== p);
    const label = p.label.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const invalidLabel = /\p{Cc}/u.test(label) || [...label].length > 80;
    const duplicate = other.some(
      (item) => item.label.replace(/[A-Z]/g, (c) => c.toLowerCase()) === label,
    );
    const memberError = !memberId.test(p.member)
      ? "Use all 64 characters, with digits and lowercase a to f only."
      : other.some((item) => item.member === p.member)
        ? "This account already has an assignment."
        : "";
    const badRows = p.rows.some(
      (key) => !root?.index?.has(key) || owners.has(key),
    );
    for (const key of p.rows) owners.set(key, p.label || "Person " + (i + 1));
    return {
      label: invalidLabel
        ? "Use up to 80 characters without control characters."
        : duplicate && label
          ? "Use a different label for each person."
          : "",
      member: p.member && memberError,
      valid:
        !!label &&
        !invalidLabel &&
        !duplicate &&
        !memberError &&
        p.deadline > now &&
        p.deadline <= deadline &&
        p.rows.length > 0 &&
        !badRows &&
        p.fields.length > 0 &&
        p.fields.every((f) => root?.fields.includes(f)),
    };
  });
  const valid = !!root && issues.every((issue) => issue.valid);
  useLayoutEffect(() => {
    onChange(assigned ? plan : null, !assigned || valid);
  }, [assigned, plan, valid, onChange]);
  const withheld = keys.filter((key) => !owners.has(key));
  const update = (index: number, patch: Partial<Draft>) =>
    setPeople(people.map((p, i) => (i === index ? { ...p, ...patch } : p)));

  return (
    <section className="assign" aria-label="App access">
      {!stock && (
        <div
          className="assign-switch"
          role="group"
          aria-label="Who can open this app"
        >
          <button
            type="button"
            aria-pressed={current === "anyone"}
            onClick={() => changeScope("anyone")}
          >
            <Link2 size={16} />
            Anyone with the link
          </button>
          <button
            type="button"
            aria-pressed={current === "workspace"}
            onClick={() => changeScope("workspace")}
          >
            <Users size={16} />
            People in this workspace
          </button>
          {canAssign && (
            <button
              type="button"
              aria-pressed={assigned}
              onClick={() => changeScope("assigned")}
            >
              <UserCheck size={16} />
              Assigned people
            </button>
          )}
        </div>
      )}
      {current === "workspace" && !stock && (
        <p>
          Members of this workspace sign in with their Untl account to open the
          app and save to it. Nobody outside the workspace can open the link.
          Invite people under Settings, then Members.
        </p>
      )}
      {assigned && (
        <>
          <p>
            Each person signs in to see only their assigned data and save their
            own results. {verify}
          </p>
          {choices.length > 0 && (
            <label>
              Primary dataset
              <Select
                value={sourceId}
                onValueChange={(nextValue) => {
                  choose(nextValue);
                  setPeople(
                    people.map((person) => ({
                      ...person,
                      rows: [],
                      fields: [],
                    })),
                  );
                  edit(0);
                }}
              >
                {!root && <option value="">Choose a dataset</option>}
                {choices.map(({ dataset }) => (
                  <option key={dataset.id} value={dataset.id}>
                    {dataset.name} ({dataset.key})
                  </option>
                ))}
              </Select>
            </label>
          )}
          {!root ? (
            <p className="studio-warning">
              Attach a dataset and include its unique key. Each key must be text
              up to 256 characters or a safe whole number.
            </p>
          ) : (
            <>
              {choices.length > 1 && (
                <p>
                  Changing the primary dataset clears row and field choices for
                  everyone.
                </p>
              )}
              {people.map((person, i) => {
                const current = active === i;
                const taken = new Map(owners);
                person.rows.forEach((key) => taken.delete(key));
                return (
                  <section className="assign-person" key={i}>
                    <button
                      type="button"
                      className="assign-head"
                      aria-expanded={current}
                      onClick={() => edit(current ? null : i)}
                    >
                      {current ? (
                        <ChevronDown size={16} />
                      ) : (
                        <ChevronRight size={16} />
                      )}
                      <strong>
                        {person.label.trim() || "Person " + (i + 1)}
                      </strong>
                      <span>
                        {plural(person.rows.length, "row")},{" "}
                        {plural(person.fields.length, "field")}
                      </span>
                      {issues[i].valid ? (
                        <Check
                          size={16}
                          className="assign-ready"
                          aria-label="Ready"
                        />
                      ) : (
                        <span>Incomplete</span>
                      )}
                    </button>
                    {current && (
                      <div className="assign-body">
                        <label>
                          Label
                          <input
                            placeholder="Name or role"
                            value={person.label}
                            aria-invalid={!!issues[i].label}
                            onChange={(event) =>
                              update(i, { label: event.target.value })
                            }
                          />
                          {issues[i].label && (
                            <span className="assign-error">
                              {issues[i].label}
                            </span>
                          )}
                        </label>
                        <AccountInput
                          value={person.member}
                          change={(member) => update(i, { member })}
                          error={issues[i].member}
                        />
                        <RowPicker
                          key={sourceId}
                          field={root.dataset.key}
                          keys={keys}
                          taken={taken}
                          chosen={person.rows}
                          change={(rows) => update(i, { rows })}
                        />
                        {stock ? (
                          <p>
                            Only the ID, item and site appear on the counter.
                            The server uses {stock} to check each count.
                          </p>
                        ) : (
                          <div className="assign-group">
                            <strong>
                              Visible fields in {root.dataset.name}
                            </strong>
                            <div className="scope-fieldlist">
                              {root.fields.map((field) => {
                                const checked = person.fields.includes(field);
                                return (
                                  <button
                                    type="button"
                                    key={field}
                                    aria-pressed={checked}
                                    className={
                                      "scope-field" +
                                      (checked ? " scope-field-on" : "")
                                    }
                                    onClick={() =>
                                      update(i, {
                                        fields: toggled(person.fields, field),
                                      })
                                    }
                                  >
                                    {checked ? (
                                      <CheckSquare size={14} />
                                    ) : (
                                      <Square size={14} />
                                    )}
                                    {field}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        <EndTime
                          value={person.until}
                          deadline={deadline}
                          change={(until) => update(i, { until })}
                          now={now}
                        />
                        {person.rows.length > 0 && (
                          <div className="assign-group">
                            <strong>Assigned {root.dataset.key} values</strong>
                            <Values items={person.rows} />
                            <LinkedRows
                              context={context}
                              sources={sources}
                              root={root}
                              person={person}
                            />
                          </div>
                        )}
                        {people.length > 1 && (
                          <button
                            type="button"
                            className="u-link assign-danger"
                            onClick={() => {
                              setPeople(people.filter((_, j) => j !== i));
                              edit(null);
                            }}
                          >
                            Remove person
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
              <div className="assign-row">
                <button
                  type="button"
                  className="studio-tool"
                  disabled={people.length >= 20 || !withheld.length}
                  onClick={() => {
                    setPeople([...people, fresh()]);
                    edit(people.length);
                  }}
                >
                  <Plus />
                  Add person
                </button>
                <span role="status">
                  {issues.filter((issue) => issue.valid).length} of{" "}
                  {people.length} ready
                </span>
              </div>
              {withheld.length > 0 ? (
                <details>
                  <summary>
                    {plural(withheld.length, "unassigned row")} withheld from
                    everyone
                  </summary>
                  <Values items={withheld} />
                </details>
              ) : (
                <span>All primary rows assigned.</span>
              )}
              {people.length === 20 && (
                <p>Each app supports up to 20 people.</p>
              )}
              {!valid && (
                <p>
                  Give each person a unique label and Account ID, at least one
                  row and one field, and a valid end time.
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function ParticipantLink({ id }: { id: string }) {
  const url = location.origin + "/#participate/" + id;
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (status !== "Copied") return;
    const timeout = window.setTimeout(() => setStatus(""), 2000);
    return () => clearTimeout(timeout);
  }, [status]);
  async function copy() {
    try {
      if (!(await copyText(url))) throw new Error("copy failed");
      setStatus("Copied");
    } catch {
      setStatus("Select the link and copy it manually.");
    }
  }
  return (
    <div className="assign-share">
      <h2>One link for everyone assigned</h2>
      <p>
        Send this link to each person. They must sign in with the Untl account
        you assigned. Their data and results stay separate.
      </p>
      <div className="assign-row">
        <input
          aria-label="Participant link"
          readOnly
          value={url}
          onFocus={(event) => event.target.select()}
        />
        <button type="button" className="u-primary" onClick={copy}>
          <Clipboard size={15} />
          Copy participant link
        </button>
      </div>
      {status && <span role="status">{status}</span>}
    </div>
  );
}

function Results({ slot, file }: { slot: Slot; file: string }) {
  const entries = Object.entries(slot.state);
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(slot.state, null, 2)], {
        type: "application/json",
      }),
    );
    link.download = file + ".json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  if (!entries.length) return <p>No saved results.</p>;
  return (
    <div className="assign-group">
      <div className="assign-row">
        <strong>Private results</strong>
        <button type="button" className="studio-tool" onClick={download}>
          <Download />
          Export JSON
        </button>
      </div>
      <dl className="assign-results">
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              {value && typeof value === "object" ? (
                <details>
                  <summary>
                    {Array.isArray(value)
                      ? plural(value.length, "item")
                      : plural(Object.keys(value).length, "field")}
                  </summary>
                  <pre>{JSON.stringify(value, null, 2)}</pre>
                </details>
              ) : value === null ? (
                "Empty"
              ) : (
                String(value)
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type Operation = "Reassign" | "Change end time" | "Revoke access";

function ChangeAccess({
  app,
  slot,
  slots,
  mode,
  now,
  reload,
  close,
  confirm,
}: {
  app: AppRun;
  slot: Slot;
  slots: Slot[];
  mode: Operation;
  now: number;
  reload: () => Promise<void>;
  close: () => void;
  confirm: (message: string) => void;
}) {
  const reassign = mode === "Reassign";
  const revoke = mode === "Revoke access";
  const [member, setMember] = useState(reassign ? "" : slot.member);
  const [until, setUntil] = useState(
    slot.deadline <= now || slot.deadline === app.deadline
      ? null
      : local(slot.deadline),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const deadline = until === null ? app.deadline : parseLocalInput(until);
  const problem = !memberId.test(member)
    ? "Use all 64 characters, with digits and lowercase a to f only."
    : reassign && member === slot.member
      ? "Choose a different account for this assignment."
      : slots.some(
            (other) =>
              other.id !== slot.id && other.member === member && !other.revoked,
          )
        ? "Revoke this account’s other assignment first."
        : "";
  const ready =
    revoke ||
    (!problem &&
      deadline > now &&
      deadline <= app.deadline &&
      (reassign || deadline !== slot.deadline));

  async function save() {
    if (!ready || busy || stale) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/apps/" + app.id + "/access", {
        slot: slot.id,
        version: app.version,
        member: revoke ? null : member,
        deadline: revoke ? slot.deadline : deadline,
      });
      setStale(true);
      confirm(
        revoke
          ? "Access revoked."
          : reassign
            ? "Reassigned. Previous results moved to the archive."
            : "End time updated.",
      );
      await reload();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 410))
        setStale(true);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="assign-change">
      <strong>
        {mode} for {slot.label}
      </strong>
      {reassign ? (
        <>
          <p>
            The current account loses access. Its results move to the archive.
            The new person gets the same rows and fields and starts with no
            saved results.
          </p>
          <p>{verify}</p>
          <AccountInput
            value={member}
            change={setMember}
            error={member ? problem : ""}
          />
        </>
      ) : revoke ? (
        <p>
          This account will lose access immediately. Its results stay here.
          Anything the person already saw cannot be recalled.
        </p>
      ) : (
        <p>
          This account keeps its results. Access can last until the app closes
          on {date(app.deadline)}.
        </p>
      )}
      {!revoke && (
        <EndTime
          value={until}
          change={setUntil}
          deadline={app.deadline}
          now={now}
        />
      )}
      {error && (
        <p className="assign-error" role="alert">
          {error}
        </p>
      )}
      <div className="assign-row">
        <button
          type="button"
          className="u-link"
          onClick={close}
          disabled={busy}
        >
          Cancel
        </button>
        {stale ? (
          <button
            type="button"
            className="studio-tool"
            disabled={busy}
            onClick={reload}
          >
            Reload assignments
          </button>
        ) : (
          <button
            type="button"
            className={"u-primary" + (revoke ? " assign-revoke" : "")}
            disabled={!ready || busy}
            onClick={save}
          >
            {busy
              ? "Saving…"
              : reassign
                ? "Confirm reassignment"
                : revoke
                  ? "Confirm revocation"
                  : "Save end time"}
          </button>
        )}
      </div>
    </div>
  );
}

export function AccessManager({
  app,
  reload,
}: {
  app: AppRun;
  reload: () => Promise<void>;
}) {
  const slots = (app.state.assignments ?? []) as Slot[];
  const history = (app.state.history ?? []) as Slot[];
  const [receipt, setReceipt] = useState<{
    id: string;
    message: string;
  } | null>(null);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(null), 5000);
    return () => clearTimeout(timer);
  }, [receipt]);
  const now = useClock([app.deadline, ...slots.map((s) => s.deadline)]);
  const closed = !!app.closedAt || now >= app.deadline;
  const [editing, setEditing] = useState<{
    slot: Slot;
    mode: Operation;
    version: number;
  } | null>(null);
  const current =
    editing?.version === app.version && slots.includes(editing.slot)
      ? editing
      : null;
  return (
    <section className="assign assign-manager">
      {!closed && slots.length > 0 && <ParticipantLink id={app.id} />}
      {!closed &&
        app.embedOrigin &&
        (app.customDomain ? (
          <CustomDomain app={app} reload={reload} />
        ) : (
          <EmbedSnippet app={app} />
        ))}
      {!slots.length && (
        <p role="alert">
          Assignments are unavailable.{" "}
          <button type="button" className="u-link" onClick={reload}>
            Reload assignments
          </button>
        </p>
      )}
      <div>
        <h2>Assigned people</h2>
        <p>
          {closed
            ? "Access has ended. You can still review and export each person’s results."
            : "Review access and private results for each person."}
        </p>
      </div>
      {slots.map((slot, i) => {
        const scope = app.accessPlan?.assignments[i];
        const status = slot.revoked
          ? "Revoked"
          : closed
            ? "Closed"
            : slot.deadline <= now
              ? "Expired"
              : "Active";
        const modes: Operation[] = slot.revoked
          ? ["Reassign"]
          : ["Change end time", "Reassign", "Revoke access"];
        return (
          <section className="assign-person" key={slot.id}>
            <div className="assign-row">
              <h3>{slot.label}</h3>
              <strong className={status === "Active" ? "assign-ready" : ""}>
                {status}
              </strong>
            </div>
            {receipt?.id === slot.id && (
              <span role="status" className="assign-ready">
                {receipt.message}
              </span>
            )}
            <p>
              <code>
                {slot.member.slice(0, 8)}…{slot.member.slice(-6)}
              </code>{" "}
              {status === "Active" ? "Access ends " : "End time "}
              {date(slot.deadline)}
            </p>
            <details open={current?.slot === slot || undefined}>
              <summary>
                Account and access
                {scope &&
                  " (" +
                    plural(scope.rows.length, "row") +
                    ", " +
                    plural(scope.fields.length, "field") +
                    ")"}
              </summary>
              <div className="assign-group">
                <span>Account ID</span>
                <code>{slot.member}</code>
                {scope && (
                  <>
                    <span>Primary row keys</span>
                    <Values items={scope.rows} />
                    <span>Visible fields</span>
                    <Values items={scope.fields} />
                    {app.links.length > 0 && (
                      <p>
                        Matching rows from linked sources include all their
                        attached fields.
                      </p>
                    )}
                  </>
                )}
              </div>
            </details>
            {!closed &&
              (current?.slot === slot ? (
                <ChangeAccess
                  app={app}
                  slot={slot}
                  slots={slots}
                  now={now}
                  mode={current.mode}
                  reload={reload}
                  close={() => setEditing(null)}
                  confirm={(message) => setReceipt({ id: slot.id, message })}
                />
              ) : (
                <div className="assign-actions">
                  {modes.map((mode) => (
                    <button
                      type="button"
                      key={mode}
                      disabled={!!current}
                      className={
                        mode === "Revoke access"
                          ? "u-link assign-danger"
                          : "studio-tool"
                      }
                      onClick={() =>
                        setEditing({ mode, slot, version: app.version })
                      }
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              ))}
            <Results slot={slot} file={"untl-results-" + (i + 1)} />
          </section>
        );
      })}
      {history.length > 0 && (
        <section className="assign-group">
          <h2>Archived results</h2>
          <p>
            These results belong to previous assignees. New assignees cannot see
            them.
          </p>
          {history.map((slot, i) => (
            <details className="assign-person" key={i}>
              <summary>
                {slot.label} ({slot.member.slice(0, 8)}…)
              </summary>
              <code>{slot.member}</code>
              <Results slot={slot} file={"untl-archive-" + (i + 1)} />
            </details>
          ))}
        </section>
      )}
    </section>
  );
}
