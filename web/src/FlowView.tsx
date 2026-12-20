import { useEffect, useId, useRef } from "react";
import {
  ArrowRight,
  Clock,
  Code2,
  LayoutDashboard,
  ListFilter,
  LogIn,
  Send,
  Table2,
  X,
  Zap,
} from "lucide-react";
import { closeDialog, openDialog } from "./dialog";

// The Flow view: one app, what it does, in order, as a Scratch-style column of
// blocks. It is derived from the app's manifest and Contract, so it is read
// only. Each block links to the screen where that part is edited.

export type FlowViewInput = {
  title: string;
  finished: boolean;
  deadline: number;
  closedAt?: number | null;
  /** Who may open the app, from whoUses in AppLedger. */
  who: string;
  /** The row rule as one sentence, or the plain fallback. */
  ruleText: string;
  allRows: boolean;
  reads: { list: string; name: string; fields: string[] }[];
  uses: { object: string; table: string; access: "none" | "read" | "write"; asked?: string }[];
  objects: string[];
  functions: { name: string; ownerOnly: boolean; reads: string[]; writes: string[] }[];
  actions: { name: string; label: string; tool: string; source: string; confirm?: boolean }[];
  feeds: { name: string; label: string; tool: string; source: string }[];
  onAccess?: () => void;
  onCode?: () => void;
  onPreview?: () => void;
};

export type FlowKind =
  | "event"
  | "read"
  | "rule"
  | "feed"
  | "show"
  | "action"
  | "function"
  | "write"
  | "until";

export type FlowBlock = {
  id: string;
  kind: FlowKind;
  label: string;
  title: string;
  sub?: string;
  tag?: string;
  link?: { label: string; href?: string; onClick?: () => void };
};

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const list = (xs: string[]) =>
  xs.length <= 2 ? xs.join(" and ") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1];
const SOURCE_NAME: Record<string, string> = {
  postgres: "Postgres",
  http: "HTTP API",
  jira: "Jira",
  github: "GitHub",
  slack: "Slack",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  notes: "Notes",
  list: "Lists",
};
const WRITE_TOOLS = new Set([
  "postgres.write",
  "http.send",
  "jira.create",
  "jira.comment",
  "jira.transition",
  "github.review",
  "github.comment",
  "slack.post",
]);
const dateText = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** Turn the app's contract into the ordered blocks the column shows. */
export function flowBlocks(input: FlowViewInput): FlowBlock[] {
  const out: FlowBlock[] = [];
  // whoUses() names a link with no sign-in "Anyone with the link".
  const onLink = input.who === "Anyone with the link";
  out.push({
    id: "event",
    kind: "event",
    label: "When",
    title: onLink
      ? "When someone opens the link"
      : input.who === "Only you"
        ? "When you open it"
        : "When someone signs in",
    sub: input.who,
    link:
      input.onAccess && !input.finished
        ? { label: "Change access", onClick: input.onAccess }
        : undefined,
  });
  for (const r of input.reads) {
    const more = r.fields.length > 4 ? ` and ${r.fields.length - 4} more` : "";
    out.push({
      id: "read-" + r.list,
      kind: "read",
      label: "Read",
      title: `Read ${cap(r.name)}`,
      sub: `Fields: ${r.fields.slice(0, 4).join(", ")}${more}`,
      link: { label: "Open on map", href: "#map/" + r.list },
    });
  }
  for (const u of input.uses) {
    const name = cap(u.object.replace(/^map\//, ""));
    const title =
      u.access === "none"
        ? u.asked
          ? `Asks to read ${name} (not allowed yet)`
          : `No access to ${name}`
        : u.access === "write"
          ? `Read and change ${name}`
          : `Read ${name}`;
    out.push({
      id: "use-" + u.object,
      kind: "read",
      label: "Read",
      title,
      sub: `Shared map object, through its ${u.table} table`,
      link: { label: "Open on map", href: "#map/" + u.object },
    });
  }
  for (const f of input.feeds) {
    out.push({
      id: "feed-" + f.name,
      kind: "feed",
      label: "Pull",
      title: `Pull ${f.label || f.name}`,
      sub: `From ${SOURCE_NAME[f.source] ?? cap(f.source)}`,
      link: { label: "Open connections", href: "#data" },
    });
  }
  out.push({
    id: "rule",
    kind: "rule",
    label: "Who sees what",
    title: input.ruleText,
    sub: input.allRows
      ? "Every person who opens the app sees the same rows."
      : onLink
        ? "People on the link do not sign in, so this rule shows them no rows."
        : undefined,
    link:
      input.onAccess && !input.finished
        ? { label: "Change rows", onClick: input.onAccess }
        : undefined,
  });
  out.push({
    id: "show",
    kind: "show",
    label: "Show",
    title: "Show dashboard",
    sub: input.objects.length
      ? `Own tables: ${input.objects.map((o) => o.split("/").pop() ?? o).join(", ")}`
      : "The app screen",
    link: input.onPreview ? { label: "Open preview", onClick: input.onPreview } : undefined,
  });
  for (const a of input.actions) {
    const source = SOURCE_NAME[a.source] ?? cap(a.source);
    out.push({
      id: "action-" + a.name,
      kind: "action",
      label: "Action",
      title: `Action: ${a.label || a.name}`,
      sub: `${source} action`,
      tag: a.confirm ? "asks first" : undefined,
      link: input.onCode ? { label: "Edit in code", onClick: input.onCode } : undefined,
    });
    if (WRITE_TOOLS.has(a.tool)) {
      out.push({
        id: "write-" + a.name,
        kind: "write",
        label: "Write back",
        title: `Write back to ${source}`,
        sub: a.label || a.name,
        tag: a.confirm ? "asks first" : undefined,
        link: input.onCode ? { label: "Edit in code", onClick: input.onCode } : undefined,
      });
    }
  }
  for (const f of input.functions) {
    out.push({
      id: "fn-" + f.name,
      kind: "function",
      label: "Run",
      title: `Run ${cap(f.name.replace(/[-_]/g, " "))}`,
      sub: f.writes.length
        ? `Changes ${list(f.writes)}`
        : f.reads.length
          ? `Reads ${list(f.reads)}`
          : "Server function",
      tag: f.ownerOnly ? "owner only" : undefined,
      link: input.onCode ? { label: "Edit in code", onClick: input.onCode } : undefined,
    });
  }
  out.push({
    id: "until",
    kind: "until",
    label: input.finished ? "Ended" : "Until",
    title:
      input.finished && input.closedAt
        ? `Ended ${dateText(input.closedAt)}`
        : `Until ${dateText(input.deadline)}`,
    sub: input.finished
      ? "The link no longer opens. Results stay on the map."
      : "After this date the link stops working. Results stay on the map.",
    link:
      input.onAccess && !input.finished
        ? { label: "Change when it ends", onClick: input.onAccess }
        : undefined,
  });
  return out;
}

function BlockIcon({ kind }: { kind: FlowKind }) {
  const size = 14;
  if (kind === "event") return <LogIn size={size} />;
  if (kind === "read") return <Table2 size={size} />;
  if (kind === "rule") return <ListFilter size={size} />;
  if (kind === "feed") return <Table2 size={size} />;
  if (kind === "show") return <LayoutDashboard size={size} />;
  if (kind === "action") return <Zap size={size} />;
  if (kind === "function") return <Code2 size={size} />;
  if (kind === "write") return <Send size={size} />;
  return <Clock size={size} />;
}

export default function FlowView({
  input,
  onClose,
}: {
  input: FlowViewInput;
  onClose: () => void;
}) {
  const uid = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) openDialog(d);
    return () => {
      if (d?.open) closeDialog(d);
    };
  }, []);
  const blocks = flowBlocks(input);
  return (
    <dialog
      ref={ref}
      className="u-dialog fv"
      aria-labelledby={`${uid}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <button className="u-icon u-close" aria-label="Close" onClick={onClose}>
        <X size={18} />
      </button>
      <h2 id={`${uid}-title`}>How {input.title} runs</h2>
      <p className="fv-lede">
        What this app does, in order. Read only: each block links to where it is edited.
      </p>
      <ol className="fv-stack">
        {blocks.map((b) => (
          <li key={b.id} className={"fv-block is-" + b.kind}>
            <div className="fv-head">
              <span className="fv-icon" aria-hidden="true">
                <BlockIcon kind={b.kind} />
              </span>
              <span className="fv-label">{b.label}</span>
              {b.tag && <span className="fv-tag">{b.tag}</span>}
            </div>
            <strong className="fv-title">{b.title}</strong>
            {b.sub && <small className="fv-sub">{b.sub}</small>}
            {b.link &&
              (b.link.href ? (
                <a className="fv-link" href={b.link.href} onClick={onClose}>
                  {b.link.label}
                  <ArrowRight size={12} aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  className="fv-link"
                  onClick={() => {
                    onClose();
                    b.link!.onClick?.();
                  }}
                >
                  {b.link.label}
                  <ArrowRight size={12} aria-hidden="true" />
                </button>
              ))}
          </li>
        ))}
      </ol>
    </dialog>
  );
}
