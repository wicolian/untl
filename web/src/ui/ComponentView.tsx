import { Select } from "@/ui/Select";
import { useState, useRef } from "react";
import { Check, Search, Columns2, ArrowRight, X } from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent, CardFooter } from "./card";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./table";
import { bindSpec, type Spec } from "./manifest";
import type { DataRow, SharedState, Snapshot } from "../v2types";
import "./registry.css";

const show = (v: unknown) => (v === null ? "—" : String(v));
const heading = (key: string) =>
  key === "id"
    ? "ID"
    : key
        .replace(/[_-]+/g, " ")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/^./, (s) => s.toUpperCase());
type Choice = "approve" | "decline";
function decisions(state: SharedState) {
  const result = new Map<string, Choice>();
  if (Array.isArray(state.decisions))
    for (const row of state.decisions) {
      if (
        typeof row?.id === "string" &&
        (row?.decision === "approve" || row?.decision === "decline")
      )
        result.set(row.id, row.decision);
    }
  return result;
}
type Props = {
  spec: Spec;
  scope: Snapshot;
  initial?: SharedState;
  onPreviewState?: (state: SharedState) => Promise<void>;
  onRun?: (
    input: Record<string, unknown>,
  ) => Promise<{ state: SharedState; output: unknown }>;
};
export default function ComponentView(props: Props) {
  try {
    const rows = bindSpec(props.spec, props.scope);
    return <View {...props} rows={rows} />;
  } catch (e) {
    return (
      <div className="studio-frame registry rg-error" role="alert">
        <h2>Check the attached data</h2>
        <p>{(e as Error).message}</p>
      </div>
    );
  }
}
function View({
  spec: s,
  rows,
  initial = {},
  onPreviewState,
  onRun,
}: Props & { rows: DataRow[] }) {
  const [draft, simulate] = useState<SharedState>(onPreviewState ? initial : {});
  const [query, search] = useState("");
  const [left, pickLeft] = useState(0),
    [right, pickRight] = useState(1);
  const [busy, saving] = useState(false),
    [error, fail] = useState("");
  const lock = useRef(false);
  const done = decisions(onRun ? initial : draft);
  const review = s.blocks.includes("review");
  const id = (row: DataRow) => String(row[s.key]);
  const next = rows.find((row) => !done.has(id(row)));
  const approved = rows.filter((r) => done.get(id(r)) === "approve").length;
  const count = rows.filter((r) => done.has(id(r))).length;
  const columns = s.fields.filter((f) => f !== s.label && f !== s.key);
  const filtered = rows.filter((row) =>
    s.fields.some((f) =>
      show(row[f])
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    ),
  );
  async function decide(decision: Choice) {
    if (lock.current || !next) return;
    lock.current = true;
    saving(true);
    fail("");
    const input = { id: id(next), decision };
    try {
      if (onRun) {
        const { output } = await onRun(input);
        if ((output as { ok?: unknown })?.ok !== true)
          throw Error(
            "The record could not be reviewed. Reload to check the latest results.",
          );
      } else {
        const state = {
          decisions: [
            ...Array.from(done, ([id, decision]) => ({ id, decision })),
            input,
          ],
        };
        await onPreviewState?.(state);
        simulate(state);
      }
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock.current = false;
      saving(false);
    }
  }
  const select = (
    index: number,
    set: (value: number) => void,
    opposite: number,
    side: string,
  ) => (
    <Select
      aria-label={side + " record"}
      value={index}
      onValueChange={(nextValue) => set(+nextValue)}
    >
      {rows.map((row, i) => (
        <option key={i} value={i} disabled={i === opposite}>
          {show(row[s.label])}
          {s.key !== s.label ? " · " + show(row[s.key]) : ""}
        </option>
      ))}
    </Select>
  );
  return (
    <div
      className="studio-frame registry"
      data-theme={s.theme}
      data-registry={s.version}
    >
      <div className="rg-wrap">
        <header>
          <span className="rg-source">
            <i />
            {s.source}
          </span>
          <h2>{s.title}</h2>
          <p>{s.subtitle}</p>
        </header>
        {s.blocks.map((block) => {
          switch (block) {
            case "summary":
              return (
                <div className="rg-totals" key={block}>
                  {(review
                    ? [
                        ["Remaining", rows.length - count],
                        ["Approved", approved],
                        ["Declined", count - approved],
                      ]
                    : [
                        ["Records", rows.length],
                        ["Fields", s.fields.length],
                      ]
                  ).map(([label, value]) => (
                    <Card key={label}>
                      <span>{label}</span>
                      <strong>{value}</strong>
                    </Card>
                  ))}
                </div>
              );
            case "compare":
              return (
                <Card key={block}>
                  <CardHeader>
                    <Columns2 />
                    <CardTitle>Compare records</CardTitle>
                  </CardHeader>
                  {rows.length < 2 ? (
                    <CardContent>
                      Only one record is available to you.
                    </CardContent>
                  ) : (
                    <>
                      <CardContent>
                        <div className="rg-pick">
                          {select(left, pickLeft, right, "First")}
                          {select(right, pickRight, left, "Second")}
                        </div>
                      </CardContent>
                      <Table aria-label="Record comparison">
                        <TableHeader>
                          <TableRow>
                            <TableHead>Field</TableHead>
                            <TableHead>{show(rows[left][s.label])}</TableHead>
                            <TableHead>{show(rows[right][s.label])}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {s.fields
                            .filter((f) => f !== s.label)
                            .map((f) => (
                              <TableRow key={f}>
                                <TableHead>{heading(f)}</TableHead>
                                <TableCell>{show(rows[left][f])}</TableCell>
                                <TableCell>{show(rows[right][f])}</TableCell>
                              </TableRow>
                            ))}
                        </TableBody>
                      </Table>
                    </>
                  )}
                </Card>
              );
            case "review":
              return (
                <Card className="rg-review" key={block}>
                  <CardHeader>
                    <CardTitle>Review queue</CardTitle>
                    <span aria-live="polite">
                      {count} of {rows.length} reviewed
                    </span>
                  </CardHeader>
                  <progress
                    value={count}
                    max={rows.length}
                    aria-label="Completed decisions"
                  />
                  <CardContent>
                    {next ? (
                      <>
                        <div aria-live="polite">
                          <small>
                            {heading(s.key)} · {id(next)}
                          </small>
                          <h3>{show(next[s.label])}</h3>
                        </div>
                        <dl>
                          {columns.map((f) => (
                            <div key={f}>
                              <dt>{heading(f)}</dt>
                              <dd>{show(next[f])}</dd>
                            </div>
                          ))}
                        </dl>
                      </>
                    ) : (
                      <h3>All records reviewed</h3>
                    )}
                    {error && <p role="alert">{error}</p>}
                  </CardContent>
                  <CardFooter>
                    {next && (
                      <>
                        <button
                          className="rg-primary"
                          disabled={busy}
                          onClick={() => decide("approve")}
                        >
                          <Check />
                          Approve
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => decide("decline")}
                        >
                          <X />
                          Decline
                        </button>
                      </>
                    )}
                    {!onRun && (
                      <span>
                        Preview only{" "}
                        {count > 0 && (
                          <button onClick={() => simulate({})}>Reset</button>
                        )}
                      </span>
                    )}
                  </CardFooter>
                </Card>
              );
            case "table":
              return (
                <Card key={block}>
                  <CardHeader>
                    <CardTitle>Records</CardTitle>
                    <label>
                      <Search />
                      <input
                        type="search"
                        aria-label="Search records"
                        placeholder="Search records"
                        value={query}
                        onChange={(e) => search(e.target.value)}
                      />
                    </label>
                  </CardHeader>
                  {filtered.length ? (
                    <Table aria-label={s.source}>
                      <TableHeader>
                        <TableRow>
                          {s.fields.map((f) => (
                            <TableHead key={f}>{heading(f)}</TableHead>
                          ))}
                          {review && <TableHead>Decision</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filtered.map((row, i) => (
                          <TableRow key={i}>
                            {s.fields.map((f) => (
                              <TableCell key={f}>{show(row[f])}</TableCell>
                            ))}
                            {review && (
                              <TableCell>
                                {done.has(id(row))
                                  ? done.get(id(row)) === "approve"
                                    ? "Approved"
                                    : "Declined"
                                  : "Pending"}
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  ) : (
                    <CardContent>
                      No matching records.{" "}
                      <button onClick={() => search("")}>
                        Clear search <ArrowRight />
                      </button>
                    </CardContent>
                  )}
                </Card>
              );
          }
        })}
      </div>
    </div>
  );
}
