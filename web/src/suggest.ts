/**
 * Suggested apps on the business map. Fixed rules on object and field names
 * and types: no model call, the same map always gives the same suggestions.
 * Each suggestion opens a starter app (src/templates/starters.rs) as a draft,
 * shaped on the object it names.
 */
export type StarterId = "hackathon" | "sales-poc" | "admin-console" | "poc-dashboard";

type Field = { name: string; type: string };
type Obj = { id: string; name: string; kind: string; fields: Field[]; records?: number };

export type Suggestion = {
  starter: StarterId;
  title: string;
  /** One sentence: which part of the map this came from. */
  why: string;
  /** The object the draft is shaped on. The Hackathon portal has its own tables. */
  object?: { id: string; name: string; fields: Field[] };
};

const PEOPLE = /people|person|user|member|customer|contact|attendee|participant|team|founder|student|employee/i;
const EVENT = /event|hackathon|submission|project|session|registration|entr(y|ies)|demo|pitch|challenge/i;
const NUMBER_NAME = /amount|total|price|value|revenue|arr|mrr|budget|cost|count|qty|quantity|score/i;
const DATE_NAME = /date|_at$|^at$|placed|created|updated|due|deadline|close/i;
const STATUS = /^(status|stage|state|priority|approved|approval)$/i;

/** The field's type, using its name when the source did not type it. */
export function fieldType(f: Field): string {
  if (f.type === "number" || f.type === "date" || f.type === "yesno") return f.type;
  if (NUMBER_NAME.test(f.name)) return "number";
  if (DATE_NAME.test(f.name)) return "date";
  return "text";
}

const bound = (o: Obj) => ({
  id: o.id,
  name: o.name,
  fields: o.fields.map((f) => ({ name: f.name, type: fieldType(f) })),
});

export function suggestApps(objects: Obj[]): Suggestion[] {
  const out: Suggestion[] = [];
  const has = (s: StarterId) => out.some((x) => x.starter === s);
  // Suggestions read connected lists and shared map objects. App tables count
  // only when there are none, so an app opened from a suggestion does not
  // become the next suggestion's data.
  const typed = objects.filter((o) => o.fields.length > 0);
  const shared = typed.filter((o) => o.kind !== "table");
  const withFields = shared.length ? shared : typed;

  // People and an event-like object: a portal where people submit and judges score.
  const people = withFields.find(
    (o) => PEOPLE.test(o.name) || o.fields.some((f) => /^e-?mail$/i.test(f.name)),
  );
  const event = withFields.find((o) => o !== people && EVENT.test(o.name));
  if (event && (people || /hackathon|submission|pitch/i.test(event.name)))
    out.push({
      starter: "hackathon",
      title: "Hackathon portal",
      why: people
        ? `You have ${people.name} and ${event.name}: take submissions, let judges score, rank them live.`
        : `${event.name} looks like entries to judge: take submissions, score, rank them live.`,
    });

  // Amounts with dates or stages: a records table, a chart and call notes.
  const money = withFields.find(
    (o) =>
      o.fields.some((f) => fieldType(f) === "number") &&
      o.fields.some((f) => fieldType(f) === "date" || STATUS.test(f.name)),
  );
  if (money)
    out.push({
      starter: "sales-poc",
      title: "Sales POC",
      why: `${money.name} has amounts over time: a table, a chart and notes for the call.`,
      object: bound(money),
    });

  // A status-like field: change it safely, with a confirm step and an audit log.
  const status = withFields.find((o) => o.fields.some((f) => STATUS.test(f.name)) && o !== money);
  const pool = withFields.filter((o) => o !== money);
  const fallback = [...(pool.length ? pool : withFields)].sort(
    (a, b) => (b.records ?? 0) - (a.records ?? 0) || b.fields.length - a.fields.length,
  )[0];
  const admin = status ?? fallback;
  if (admin && !has("admin-console")) {
    const field = admin.fields.find((f) => STATUS.test(f.name));
    out.push({
      starter: "admin-console",
      title: "Admin console",
      why: field
        ? `${admin.name} has a ${field.name} field: change it with a confirm step and an audit log.`
        : `Edit ${admin.name} records with a confirm step and an audit log, not by hand in the database.`,
      object: bound(admin),
    });
  }
  // Numbers over time on another object: a dashboard with key numbers, a chart and the table.
  const metric = withFields.find(
    (o) =>
      o !== money &&
      o.fields.some((f) => fieldType(f) === "number") &&
      o.fields.some((f) => fieldType(f) === "date"),
  );
  if (metric && !has("poc-dashboard"))
    out.push({
      starter: "poc-dashboard",
      title: "Custom dashboard",
      why: `${metric.name} has numbers over time: key numbers, a chart and the table behind them.`,
      object: bound(metric),
    });
  return out.slice(0, 3);
}
