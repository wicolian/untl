import { Reference, type Inspiration } from "../Mobbin";
import { useMemo, useState } from "react";
import { Select as FieldSelect } from "@/ui/Select";
import { demoEnd } from "../api";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Plus, X } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  WHO_LABELS,
  endLine,
  earliestEnd,
  freeName,
  planProblems,
  removeTable,
  renameTable,
  type Plan,
  type PlanAction,
  type PlanObject,
  type PlanWho,
} from "./plan";
import "./plan.css";

const COLS = [2, 150, 298, 446];
const W = 132;
const VIEW_W = 580;
const BOX = 36;
const STEP = 46;
const TOP = 34;

const cut = (text: string, max: number) =>
  text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;

type Node = { key: string; label: string; sub?: string };

function column(plan: Plan) {
  const reads: Node[] = [];
  for (const screen of plan.screens) {
    for (const read of screen.reads) {
      if (!reads.some((n) => n.key === read.object)) {
        reads.push({ key: read.object, label: read.object, sub: "map data" });
      }
    }
  }
  const screens: Node[] = plan.screens.map((s, i) => ({
    key: "screen-" + i,
    label: s.name || "Untitled screen",
    sub: s.reads.length
      ? s.reads.map((r) => r.object).join(", ")
      : "no map data",
  }));
  const actions: Node[] = plan.actions.map((a, i) => ({
    key: "action-" + i,
    label: a.label || "Untitled action",
    sub: WHO_LABELS[a.who] ?? a.who,
  }));
  const tables: Node[] = plan.tables.map((t, i) => ({
    key: "table-" + i,
    label: t.name,
    sub: t.columns.length + (t.columns.length === 1 ? " field" : " fields"),
  }));
  return { reads, screens, actions, tables };
}

// The data flow, drawn from the plan: map data to screens, screens to actions,
// actions to the tables they write. It redraws on every edit.
function PlanDiagram({ plan }: { plan: Plan }) {
  const cols = useMemo(() => column(plan), [plan]);
  const lists = [cols.reads, cols.screens, cols.actions, cols.tables];
  const rows = Math.max(1, ...lists.map((l) => l.length));
  const height = TOP + rows * STEP + 6;
  const y = (i: number) => TOP + i * STEP;
  const mid = (i: number) => y(i) + BOX / 2;
  const curve = (x1: number, y1: number, x2: number, y2: number) =>
    `M ${x1} ${y1} C ${x1 + 20} ${y1}, ${x2 - 20} ${y2}, ${x2} ${y2}`;

  const edges: string[] = [];
  plan.screens.forEach((screen, si) => {
    for (const read of screen.reads) {
      const oi = cols.reads.findIndex((n) => n.key === read.object);
      if (oi >= 0)
        edges.push(curve(COLS[0] + W, mid(oi), COLS[1], mid(si)));
    }
  });
  plan.actions.forEach((action, ai) => {
    const screen = action.screen ?? 0;
    if (cols.screens[screen])
      edges.push(curve(COLS[1] + W, mid(screen), COLS[2], mid(ai)));
    for (const write of action.writes) {
      const ti = cols.tables.findIndex((n) => n.key === "table-" + plan.tables.findIndex((t) => t.name === write));
      if (ti >= 0) edges.push(curve(COLS[2] + W, mid(ai), COLS[3], mid(ti)));
    }
  });

  const titles = ["Reads from map", "Screens", "Actions", "Writes to"];
  return (
    <div className="plan-figure">
      <div className="plan-mobile-flow">
        {plan.screens.map((screen, index) => (
          <div key={index}>
            <strong>{screen.name || "Untitled screen"}</strong>
            {screen.reads.length > 0 && <span>Reads {screen.reads.map((r) => r.object).join(", ")}</span>}
            {plan.actions.filter((a) => (a.screen ?? 0) === index).map((action, i) => (
              <span key={i}>{action.label || "Untitled action"} → {action.writes.join(", ") || "Choose a table"}</span>
            ))}
          </div>
        ))}
      </div>
      <svg
        className="plan-svg"
        viewBox={`0 0 ${VIEW_W} ${height}`}
        role="img"
        aria-label={
          "Plan diagram: " +
          plan.screens.map((s) => s.name).join(", ") +
          " screens, " +
          plan.actions.map((a) => a.label).join(", ") +
          " actions, " +
          plan.tables.map((t) => t.name).join(", ") +
          " tables."
        }
      >
        {titles.map((title, ci) => (
          <text key={title} x={COLS[ci]} y={15} className="plan-col-name">
            {title}
          </text>
        ))}
        {edges.map((d, i) => (
          <path key={i} d={d} className="plan-edge" />
        ))}
        {lists.map((list, ci) =>
          list.length === 0 ? (
            <g key={"empty-" + ci} className="plan-node is-empty">
              <rect x={COLS[ci]} y={y(0)} width={W} height={BOX} rx={7} />
              <text x={COLS[ci] + 10} y={y(0) + 22} className="plan-node-sub">
                {ci === 0 ? "No map data" : "None yet"}
              </text>
            </g>
          ) : (
            list.map((node, i) => (
              <g key={node.key} className={"plan-node is-col-" + ci}>
                <rect x={COLS[ci]} y={y(i)} width={W} height={BOX} rx={7} />
                <text x={COLS[ci] + 10} y={y(i) + (node.sub ? 15 : 22)} className="plan-node-label">
                  {cut(node.label, 17)}
                </text>
                {node.sub && (
                  <text x={COLS[ci] + 10} y={y(i) + 28} className="plan-node-sub">
                    {cut(node.sub, 21)}
                  </text>
                )}
              </g>
            ))
          ),
        )}
      </svg>
    </div>
  );
}

function ColumnAdder({ onAdd }: { onAdd: (name: string) => void }) {
  const [value, setValue] = useState("");
  const add = () => {
    const clean = value.trim();
    if (!clean) return;
    onAdd(clean);
    setValue("");
  };
  return (
    <span className="plan-inline-add">
      <input
        aria-label="Add a column"
        placeholder="add field"
        value={value}
        maxLength={40}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
      />
      <button type="button" onClick={add} disabled={!value.trim()} aria-label="Add field">
        <Plus size={13} />
      </button>
    </span>
  );
}

export function PlanPanel({
  references,
  plan,
  objects,
  onChange,
  onApprove,
  onBack,
  busy,
  error,
}: {
  references?: Inspiration["cards"];
  plan: Plan;
  objects: PlanObject[];
  onChange: (next: Plan) => void;
  onApprove: () => void;
  onBack: () => void;
  busy?: boolean;
  error?: string;
}) {
  const problems = planProblems(plan, objects);
  const ready = problems.length === 0 && !busy;
  const taken = objects.flatMap((o) =>
    o.fields.map((f) => ({ key: o.name + "::" + f, object: o.name, field: f })),
  );

  const setScreen = (index: number, next: Partial<Plan["screens"][number]>) =>
    onChange({
      ...plan,
      screens: plan.screens.map((s, i) => (i === index ? { ...s, ...next } : s)),
    });

  const addField = (index: number, value: string) => {
    const [object, field] = value.split("::");
    if (!object || !field) return;
    onChange({
      ...plan,
      screens: plan.screens.map((s, i) => {
        if (i !== index) return s;
        const has = s.reads.some((r) => r.object === object);
        const reads = has
          ? s.reads.map((r) =>
              r.object === object && !r.fields.includes(field)
                ? { ...r, fields: [...r.fields, field] }
                : r,
            )
          : [...s.reads, { object, fields: [field] }];
        return { ...s, reads };
      }),
    });
  };

  const removeField = (index: number, object: string, field: string) =>
    onChange({
      ...plan,
      screens: plan.screens.map((s, i) =>
        i !== index
          ? s
          : {
              ...s,
              reads: s.reads
                .map((r) =>
                  r.object === object
                    ? { ...r, fields: r.fields.filter((f) => f !== field) }
                    : r,
                )
                .filter((r) => r.fields.length > 0),
            },
      ),
    });

  const setAction = (index: number, next: Partial<PlanAction>) =>
    onChange({
      ...plan,
      actions: plan.actions.map((a, i) => (i === index ? { ...a, ...next } : a)),
    });

  const toggleWrite = (index: number, table: string) => {
    const action = plan.actions[index];
    const writes = action.writes.includes(table)
      ? action.writes.filter((w) => w !== table)
      : [...action.writes, table];
    setAction(index, { writes });
  };

  return (
    <div className="plan">
      <div className="plan-inner">
        <header className="plan-head">
          <div>
            <h2>Your plan</h2>
            <p className="plan-quiet">{endLine(plan.end)}</p>
            <div className="plan-summary">
              <div className="plan-field">
                <Label htmlFor="plan-purpose">Purpose</Label>
                <Textarea id="plan-purpose" rows={2} value={plan.purpose} maxLength={240}
                  onChange={(e) => onChange({ ...plan, purpose: e.target.value })} />
              </div>
              <div className="plan-field">
                <Label htmlFor="plan-audience">Who will use it</Label>
                <Textarea id="plan-audience" rows={2} value={plan.who} maxLength={160}
                  onChange={(e) => onChange({ ...plan, who: e.target.value })} />
              </div>
            </div>
          </div>
        </header>

        {!!references?.length && (
          <section aria-label="Design references from Mobbin">
            <p className="plan-quiet">Design references from Mobbin</p>
            <div className="mobbin-cards">
              {references.map((card) => <Reference key={card.url} {...card} />)}
            </div>
          </section>
        )}

        <section className="plan-card plan-card-diagram" aria-label="How it fits together">
          <PlanDiagram plan={plan} />
        </section>

        <section className="plan-card" aria-label="Screens">
          <div className="plan-card-head">
            <h3>Screens</h3>
            <span>{plan.screens.length} in the app</span>
          </div>
          <div className="plan-rows">
            {plan.screens.map((screen, i) => (
              <div className="plan-row" key={i}>
                <div className="plan-row-main">
                  <input
                    className="plan-name"
                    aria-label={`Screen ${i + 1} name`}
                    value={screen.name}
                    maxLength={48}
                    onChange={(e) => setScreen(i, { name: e.target.value })}
                  />
                  <Textarea
                    rows={2}
                    className="plan-description"
                    aria-label={`What screen ${i + 1} shows`}
                    value={screen.shows}
                    maxLength={200}
                    onChange={(e) => setScreen(i, { shows: e.target.value })}
                  />
                </div>
                <div className="plan-chips">
                  {screen.reads.length === 0 && (
                    <span className="plan-quiet">Shows what people add</span>
                  )}
                  {screen.reads.map((read) =>
                    read.fields.map((field) => (
                      <span className="plan-chip" key={read.object + "." + field}>
                        <span>
                          {read.object}.{field}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove ${read.object}.${field} from ${screen.name}`}
                          onClick={() => removeField(i, read.object, field)}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    )),
                  )}
                  {objects.length > 0 && (
                    <FieldSelect
                      className="plan-add-select"
                      aria-label={`Add a field to ${screen.name}`}
                      value=""
                      onValueChange={(value) => addField(i, value)}
                    >
                      <option value="" disabled>Add a field…</option>
                      {taken
                        .filter(
                          (t) =>
                            !screen.reads.some(
                              (r) =>
                                r.object === t.object &&
                                r.fields.includes(t.field),
                            ),
                        )
                        .map((t) => (
                          <option key={t.key} value={t.key}>
                            {`${t.object}.${t.field}`}
                          </option>
                        ))}
                    </FieldSelect>
                  )}
                </div>
                {plan.screens.length > 1 && (
                  <button
                    type="button"
                    className="plan-remove"
                    aria-label={`Remove screen ${screen.name}`}
                    onClick={() =>
                      onChange({
                        ...plan,
                        screens: plan.screens.filter((_, at) => at !== i),
                        actions: plan.actions.map((a) => {
                          const index = a.screen ?? 0;
                          return { ...a, screen: index === i ? 0 : index > i ? index - 1 : index };
                        }),
                      })
                    }
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            className="plan-add"
            onClick={() =>
              onChange({
                ...plan,
                screens: [
                  ...plan.screens,
                  {
                    name: "New screen",
                    shows: "What this screen shows",
                    reads: [],
                  },
                ],
              })
            }
          >
            <Plus size={14} /> Add screen
          </button>
        </section>

        <section className="plan-card" aria-label="Tables">
          <div className="plan-card-head">
            <h3>Tables it keeps</h3>
            <span>What people add, saved on the server</span>
          </div>
          <div className="plan-rows">
            {plan.tables.length === 0 && (
              <p className="plan-quiet">Nothing is saved yet. Add a table for what people add or decide.</p>
            )}
            {plan.tables.map((table) => (
              <div className="plan-row" key={table.name}>
                <div className="plan-row-main">
                  <input
                    className="plan-name plan-name-mono"
                    aria-label="Table name"
                    value={table.name}
                    maxLength={40}
                    onChange={(e) =>
                      onChange(renameTable(plan, table.name, e.target.value))
                    }
                  />
                </div>
                <div className="plan-chips">
                  {table.columns.map((col) => (
                    <span className="plan-chip" key={col}>
                      <span>{col}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${col} from ${table.name}`}
                        onClick={() =>
                          onChange({
                            ...plan,
                            tables: plan.tables.map((t) =>
                              t.name === table.name
                                ? { ...t, columns: t.columns.filter((c) => c !== col) }
                                : t,
                            ),
                          })
                        }
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                  <ColumnAdder
                    onAdd={(col) =>
                      onChange({
                        ...plan,
                        tables: plan.tables.map((t) =>
                          t.name === table.name && !t.columns.includes(col)
                            ? { ...t, columns: [...t.columns, col] }
                            : t,
                        ),
                      })
                    }
                  />
                </div>
                <button
                  type="button"
                  className="plan-remove"
                  aria-label={`Remove table ${table.name}`}
                  onClick={() => onChange(removeTable(plan, table.name))}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="plan-add"
            onClick={() => {
              const name = freeName("notes", plan.tables.map((t) => t.name));
              onChange({
                ...plan,
                tables: [...plan.tables, { name, columns: ["author", "note"] }],
              });
            }}
          >
            <Plus size={14} /> Add table
          </button>
        </section>

        <section className="plan-card" aria-label="Actions">
          <div className="plan-card-head">
            <h3>Actions</h3>
            <span>Where it runs, who can run it and what it writes</span>
          </div>
          <div className="plan-rows">
            {plan.actions.length === 0 && (
              <p className="plan-quiet">No actions yet. Add one so people can change something.</p>
            )}
            {plan.actions.map((action, i) => (
              <div className="plan-row plan-row-action" key={i}>
                <div className="plan-row-main">
                  <textarea
                    rows={2}
                    className="plan-name"
                    aria-label={`Action ${i + 1} label`}
                    value={action.label}
                    maxLength={48}
                    onChange={(e) => setAction(i, { label: e.target.value })}
                  />
                  <span className="plan-line">{action.does}</span>
                </div>
                <div className="plan-action-controls">
                  <Select value={String(action.screen ?? 0)}
                    onValueChange={(value) => setAction(i, { screen: Number(value) })}>
                    <SelectTrigger className="plan-who" aria-label={`Screen for ${action.label}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {plan.screens.map((s, index) => (
                        <SelectItem key={index} value={String(index)}>{s.name || `Screen ${index + 1}`}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={action.who}
                    onValueChange={(value) =>
                      setAction(i, { who: value as PlanWho })
                    }
                  >
                    <SelectTrigger
                      className="plan-who"
                      aria-label={`Who can run ${action.label}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {(Object.keys(WHO_LABELS) as PlanWho[]).map((who) => (
                          <SelectItem key={who} value={who}>
                            {WHO_LABELS[who]}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <div className="plan-chips" role="group" aria-label={`Tables ${action.label} writes`}>
                    {plan.tables.map((table) => {
                      const on = action.writes.includes(table.name);
                      return (
                        <button
                          key={table.name}
                          type="button"
                          className={"plan-toggle" + (on ? " is-on" : "")}
                          aria-pressed={on}
                          onClick={() => toggleWrite(i, table.name)}
                        >
                          {on ? "Writes " : "Skip "}
                          {table.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className="plan-remove"
                  aria-label={`Remove action ${action.label}`}
                  onClick={() =>
                    onChange({
                      ...plan,
                      actions: plan.actions.filter((_, at) => at !== i),
                    })
                  }
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="plan-add"
            disabled={plan.tables.length === 0}
            title={
              plan.tables.length === 0
                ? "Add a table first so the action has something to write"
                : undefined
            }
            onClick={() =>
              onChange({
                ...plan,
                actions: [
                  ...plan.actions,
                  {
                    label: "Add note",
                    who: "anyone",
                    writes: [plan.tables[0].name],
                    does: "Saves a note on the row.",
                  },
                ],
              })
            }
          >
            <Plus size={14} /> Add action
          </button>
        </section>

        <section className="plan-card plan-card-rule" aria-label="Rule and end">
          <div className="plan-field">
            <label htmlFor="plan-row-rule">Row rule</label>
            <input
              id="plan-row-rule"
              value={plan.rowRule}
              maxLength={240}
              onChange={(e) => onChange({ ...plan, rowRule: e.target.value })}
            />
            <small>One record per what, and who may change it.</small>
          </div>
          <div className="plan-field">
            <span className="plan-label">Ends when</span>
            <div className="plan-end">
              <div className="plan-seg" role="group" aria-label="End condition">
                <button
                  type="button"
                  aria-pressed={plan.end.kind === "date"}
                  onClick={() =>
                    onChange({
                      ...plan,
                      end: {
                        kind: "date",
                        value:
                          plan.end.kind === "date" && plan.end.value
                            ? plan.end.value
                            : new Date(demoEnd() ?? Date.now() + 30 * 86400000)
                                .toISOString()
                                .slice(0, 10),
                      },
                    })
                  }
                >
                  A date
                </button>
                <button
                  type="button"
                  aria-pressed={plan.end.kind === "stage"}
                  onClick={() =>
                    onChange({
                      ...plan,
                      end: {
                        kind: "stage",
                        value: plan.end.kind === "stage" ? plan.end.value : "Closed Won",
                      },
                    })
                  }
                >
                  A deal stage
                </button>
              </div>
              {plan.end.kind === "date" ? (
                <input
                  type="date"
                  aria-label="End date"
                  min={earliestEnd()}
                  max={demoEnd() ? earliestEnd() : undefined}
                  value={plan.end.value}
                  onChange={(e) =>
                    onChange({ ...plan, end: { kind: "date", value: e.target.value } })
                  }
                />
              ) : (
                <input
                  aria-label="End stage"
                  value={plan.end.value}
                  maxLength={60}
                  placeholder="Closed Won"
                  onChange={(e) =>
                    onChange({ ...plan, end: { kind: "stage", value: e.target.value } })
                  }
                />
              )}
            </div>
          </div>
        </section>

        <footer className="plan-foot">
          <div className="plan-foot-text">
            {error ? (
              <p className="plan-error" role="alert">
                {error}
              </p>
            ) : problems.length > 0 ? (
              <ul className="plan-problems" role="alert">
                {problems.slice(0, 3).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : (
              <p className="plan-hint">
                The builder follows this plan. You can change the app by chat after it builds.
              </p>
            )}
          </div>
          <div className="plan-foot-actions">
            <button
              type="button"
              className="plan-back"
              onClick={onBack}
              disabled={busy}
            >
              Start over
            </button>
            <button
              type="button"
              className="u-primary plan-approve"
              onClick={onApprove}
              disabled={!ready}
            >
              {busy ? "Building…" : "Approve and build"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
