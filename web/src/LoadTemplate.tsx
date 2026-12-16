import { useState } from "react";
import { Braces, FileUp } from "lucide-react";
import type { Source } from "./types";
import { importTemplate } from "./template";

const example = JSON.stringify(
  {
    format: "untl/v1",
    kind: "review",
    people: 3,
    reviewsPerItem: 2,
    rubric: ["Craft", "Impact"],
    durationMinutes: 1440,
    topN: 1,
  },
  null,
  2,
);
export default function LoadTemplate({
  source,
  onChoose,
}: {
  source?: Source;
  onChoose: (input: string) => void;
}) {
  const [raw, set] = useState(""),
    [error, fail] = useState("");
  function save() {
    try {
      importTemplate(
        raw,
        source ?? {
          name: "Sample projects",
          id: "sample",
          items: Array.from({ length: 3 }, (_, id) => ({
            id: String(id),
            team: "",
            title: "Project",
            detail: "",
          })),
          createdAt: 0,
        },
      );
      onChoose(raw.trim());
    } catch (e) {
      fail((e as Error).message);
    }
  }
  return (
    <section className="load-template">
      <h2>Import a template</h2>
      <p>
        Use a workflow from another team or AI assistant. It will run on{" "}
        <strong>{source?.name || "Sample projects"}</strong> after your
        approval.
      </p>
      <textarea
        className="u-code"
        spellCheck={false}
        autoFocus
        aria-label="Untl template JSON"
        placeholder="Paste untl/v1 JSON here"
        maxLength={5000}
        value={raw}
        onChange={(e) => {
          set(e.target.value);
          fail("");
        }}
      />
      <div className="u-row">
        <button
          className="template-btn"
          onClick={() => {
            set(example);
            fail("");
          }}
        >
          <Braces size={16} />
          Try an example
        </button>
        <label className="u-link">
          <FileUp size={16} />
          Choose a file
          <input
            aria-label="Choose template file"
            type="file"
            accept=".json"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              e.target.value = "";
              try {
                if (f.size > 20000) throw Error();
                const txt = await f.text();
                if (txt.length > 5000) throw Error();
                set(txt);
                fail("");
              } catch {
                fail("Choose a readable JSON file under 5,000 characters.");
              }
            }}
          />
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="u-primary" disabled={!raw.trim()} onClick={save}>
        Use template
      </button>
    </section>
  );
}
