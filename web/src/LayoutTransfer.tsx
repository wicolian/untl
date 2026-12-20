import { Select } from "@/ui/Select";
import { useRef, useState } from "react";
import {
  ArrowRight,
  ArrowLeft,
  Download,
  FileUp,
  KeyRound,
  ListChecks,
  Palette,
  PanelTop,
  Type,
  Rows3,
  Table2,
  Columns2,
} from "lucide-react";
import { api } from "./api";
import type { Dataset } from "./v2types";
import type { Spec } from "./ui/manifest";
import { parseLayout, bindLayout, type Layout } from "./ui/portable";
import "./transfer.css";

const blocks = {
  summary: [PanelTop, "Summary"],
  review: [ListChecks, "Review"],
  compare: [Columns2, "Compare"],
  table: [Table2, "Table"],
} as const;
function Overview({ layout }: { layout: Layout }) {
  return (
    <div className="lt-overview" data-palette={layout.theme}>
      <div className="lt-line">
        <span>
          <Palette size={15} />
          {{ forest: "Forest", ink: "Ink", cobalt: "Cobalt" }[layout.theme]}
        </span>
        <span>
          {layout.roles.length} {layout.roles.length === 1 ? "field" : "fields"}
        </span>
      </div>
      <div className="lt-flow">
        {layout.blocks.map((block, i) => {
          const [Icon, name] = blocks[block];
          return (
            <span key={block}>
              {i > 0 && <ArrowRight size={12} />}
              <strong>
                <Icon size={16} />
                {name}
              </strong>
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function ExportLayout({
  layout,
  onDownload,
  onCancel,
}: {
  layout: Layout;
  onDownload: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="lt-transfer">
      <Overview layout={layout} />
      <h3>What travels with the template</h3>
      <p>
        Block order, theme and field roles. The file leaves out your app name,
        field names, records, code, connections and access settings.
      </p>
      <p>
        In a new workspace, choose <strong>Import template</strong> and map the
        fields. The new owner reviews access before launch.
      </p>
      <div className="studio-footer">
        <button className="u-link" onClick={onCancel}>
          Cancel
        </button>
        <button className="u-primary" onClick={onDownload}>
          <Download size={15} /> Download template
        </button>
      </div>
    </div>
  );
}

const roleName = {
  key: "Record ID",
  "key-label": "ID and display name",
  label: "Display name",
  detail: "Detail",
};
const sample: Layout = {
  format: "untl/layout-v1",
  theme: "forest",
  blocks: ["summary", "review", "table"],
  roles: ["key", "label", "detail"],
};

export function LayoutBinder({
  datasets,
  connect,
  onUse,
}: {
  datasets: Dataset[];
  connect: () => void;
  onUse: (spec: Spec, id: string) => void;
}) {
  const [layout, load] = useState<Layout>();
  const [text, paste] = useState("");
  const [id, choose] = useState("");
  const [title, name] = useState("");
  const [fields, assign] = useState<string[]>([]);
  const [error, fail] = useState("");
  const [checked, pass] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [reading, wait] = useState(false);
  const source = datasets.find((d) => d.id === id);
  const review = layout?.blocks.includes("review");
  async function admit(view: Layout) {
    wait(true);
    try {
      const result = await api<{ layout: Layout; importAllowed: boolean }>(
        "/api/templates/import",
        { layout: view },
      );
      if (!result.importAllowed)
        throw Error("This workspace cannot import templates.");
      load(parseLayout(result.layout));
      pass(true);
      fail("");
      paste("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  async function read(raw: string) {
    let view: Layout;
    try {
      view = parseLayout(JSON.parse(raw));
    } catch {
      fail(
        "Choose an Untl layout JSON file. For an HTML skill, use the source editor instead.",
      );
      return;
    }
    await admit(view);
  }
  function apply() {
    if (!layout || !source) return;
    try {
      onUse(bindLayout(layout, source, fields, title.trim()), source.id);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  const alert = error && <p role="alert">{error}</p>;
  if (!layout)
    return (
      <div className="lt-transfer">
        <p>
          Bring a component layout into your workspace. You choose the data and
          who can see it.
        </p>
        <input
          hidden
          ref={file}
          type="file"
          accept=".json,application/json"
          aria-label="Layout file"
          onChange={async (e) => {
            const selected = e.target.files?.[0];
            e.target.value = "";
            if (!selected) return;
            if (selected.size > 4096) {
              fail("Choose a layout file under 4 KB.");
              return;
            }
            wait(true);
            try {
              await read(await selected.text());
            } catch {
              fail("The file could not be read. Choose it again.");
            } finally {
              wait(false);
            }
          }}
        />
        <button
          className="lt-file"
          disabled={reading}
          onClick={() => file.current?.click()}
        >
          <FileUp size={24} />
          <strong>{reading ? "Reading file…" : "Choose a template"}</strong>
          <span>Untl layout · JSON up to 4 KB</span>
        </button>
        <details>
          <summary>Paste layout JSON</summary>
          <textarea
            aria-label="Layout JSON"
            value={text}
            maxLength={4096}
            spellCheck={false}
            onChange={(e) => {
              paste(e.target.value);
              fail("");
            }}
          />
          <button
            className="studio-tool"
            disabled={reading || !text.trim()}
            onClick={() => void read(text)}
          >
            {reading ? "Checking…" : "Read layout"}
          </button>
        </details>
        {alert}
        <div className="lt-example">
          No file yet?{" "}
          <button
            className="u-link"
            disabled={reading}
            onClick={() => {
              fail("");
              void admit(sample);
            }}
          >
            Try a review layout
          </button>
        </div>
      </div>
    );
  const ready =
    !!title.trim() &&
    !!source &&
    fields.length === layout.roles.length &&
    fields.every(Boolean);
  const detailCount = layout.roles.filter((r) => r === "detail").length;
  function reason(d: Dataset) {
    if (!d.rows.length) return "No records";
    if (review && !d.key) return "Needs a unique key";
    if (d.fields.length < layout!.roles.length) return "Needs more fields";
    return "";
  }
  const choices = datasets.some((d) => !reason(d));
  return (
    <div className="lt-transfer">
      <Overview layout={layout} />
      {checked && (
        <p className="lt-checked">
          Checked on the server: this template has no data or credentials, your
          workspace can import it and the license is active. Public listings
          stay off.
        </p>
      )}
      {choices ? (
        <>
          <label>
            App name
            <input
              value={title}
              placeholder="Weekly review"
              maxLength={80}
              onChange={(e) => {
                name(e.target.value);
                fail("");
              }}
            />
          </label>
          <label>
            Dataset
            <Select
              value={id}
              onValueChange={(nextValue) => {
                const next = datasets.find((d) => d.id === nextValue);
                choose(nextValue);
                fail("");
                assign(
                  layout.roles.map((role) =>
                    review && role.startsWith("key") ? (next?.key ?? "") : "",
                  ),
                );
              }}
            >
              <option value="">Choose your data</option>
              {datasets.map((d) => (
                <option key={d.id} value={d.id} disabled={!!reason(d)}>
                  {d.name} ·{" "}
                  {reason(d) ||
                    d.rows.length +
                      (d.rows.length === 1 ? " record" : " records")}
                </option>
              ))}
            </Select>
          </label>
          {source && (
            <div className="lt-fields">
              {layout.roles.map((role, i) => {
                const Icon = role.startsWith("key")
                  ? KeyRound
                  : role === "label"
                    ? Type
                    : Rows3;
                const description =
                  roleName[role] +
                  (role === "detail" && detailCount > 1
                    ? " " +
                      layout.roles.slice(0, i + 1).filter((r) => r === "detail")
                        .length
                    : "");
                return (
                  <label key={i}>
                    <span>
                      <Icon size={15} />
                      {description}
                    </span>
                    <Select
                      value={fields[i] ?? ""}
                      disabled={review && role.startsWith("key")}
                      onValueChange={(nextValue) => {
                        fail("");
                        assign(
                          fields.map((f, j) => (i === j ? nextValue : f)),
                        );
                      }}
                    >
                      <option value="">Choose a field</option>
                      {source.fields.map((f) => (
                        <option
                          key={f}
                          disabled={fields.includes(f) && fields[i] !== f}
                          value={f}
                        >
                          {f}
                        </option>
                      ))}
                    </Select>
                  </label>
                );
              })}
            </div>
          )}
          <p>
            Only mapped fields enter this draft. Set a new audience and end time
            when you launch.
          </p>
        </>
      ) : (
        <>
          <h3>Connect a dataset first</h3>
          <p>
            Choose data with at least {layout.roles.length}{" "}
            {layout.roles.length === 1 ? "field" : "fields"}
            {review ? " and a unique record ID" : ""}. Then open the template
            again.
          </p>
        </>
      )}
      {alert}
      <div className="studio-footer">
        <button
          className="u-link"
          onClick={() => {
            load(undefined);
            choose("");
            assign([]);
            name("");
            fail("");
          }}
        >
          <ArrowLeft size={14} /> Back
        </button>
        {choices ? (
          <button className="u-primary" disabled={!ready} onClick={apply}>
            Preview with my data <ArrowRight size={15} />
          </button>
        ) : (
          <button className="u-primary" onClick={connect}>
            Connect data
          </button>
        )}
      </div>
    </div>
  );
}
