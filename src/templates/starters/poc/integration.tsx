import { ArrowRight, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section, StatusDot } from "@/kit/layout";
import { readTable, type TableRow } from "@/lib/untl";
import { config, Empty, Records, words, Workspace } from "./Workspace";

type Step = TableRow & {
  record: string;
  step: string;
  status: string;
  detail: string;
};
async function load() {
  const [records, runs] = await Promise.all([
    readTable("records"),
    readTable<Step>("runs"),
  ]);
  return { records, runs };
}

export default function App() {
  return (
    <Workspace load={load}>
      {({ records, runs }, { manager, run }) => {
        const sent = runs.filter(
          (row) => row.step === "Send (preview)" && row.status === "ok",
        ).length;
        const failed = runs.filter((row) => row.status === "failed").length;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 font-medium [&_svg]:size-4 [&_svg]:text-muted-foreground">
                Read <ArrowRight /> Map <ArrowRight /> Check and send (preview)
              </div>
              {!!records.length && (
                <Button
                  onClick={() =>
                    run(
                      "run_preview",
                      {},
                      (out) =>
                        `Preview complete. ${out.sent} would be sent, ${out.failed} failed.`,
                    )
                  }
                >
                  <Play />
                  Run the preview
                </Button>
              )}
            </div>
            {!records.length ? (
              <Empty
                title={`No ${config.label} yet`}
                manager={manager}
                hint={
                  config.bound
                    ? "Rows will appear when the connected data has them."
                    : "Add a record below."
                }
                action="Load sample records"
                onLoad={
                  config.sample
                    ? () => run("load_sample", {}, "Sample records loaded.")
                    : undefined
                }
              />
            ) : (
              <Section
                title={config.label}
                count={records.length}
                description={
                  records.length > 50
                    ? "Previewing the first 50 records."
                    : undefined
                }
              >
                <Records rows={records.slice(0, 50)} />
              </Section>
            )}
            {!!runs.length && (
              <Section
                title="Log"
                description={`${sent} would be sent, ${failed} failed.`}
                actions={
                  manager && (
                    <Button
                      variant="outline"
                      onClick={() => run("clear_log", {}, "Log cleared.")}
                    >
                      Clear the log
                    </Button>
                  )
                }
              >
                <ol className="divide-y rounded-xl border bg-card">
                  {runs
                    .slice(-60)
                    .reverse()
                    .map((row) => (
                      <li
                        key={row.id}
                        className="grid items-start gap-2 p-4 sm:grid-cols-[9rem_7rem_4rem_1fr]"
                      >
                        <strong className="font-medium">{row.record}</strong>
                        <span>{row.step}</span>
                        <StatusDot
                          tone={row.status === "ok" ? "success" : "danger"}
                        >
                          {row.status === "ok" ? "OK" : "Failed"}
                        </StatusDot>
                        <span className="text-muted-foreground">
                          {row.detail}
                        </span>
                      </li>
                    ))}
                </ol>
              </Section>
            )}
            {!config.bound && (
              <Section title="Add a record">
                <form
                  className="grid items-end gap-4 rounded-xl border bg-card p-5 sm:grid-cols-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    if (
                      await run(
                        "add_record",
                        Object.fromEntries(new FormData(form)),
                        "Record added.",
                      )
                    )
                      form.reset();
                  }}
                >
                  {config.cols.map((col, index) => (
                    <label className="grid gap-2" key={col.name}>
                      {words(col.name)}
                      <Input
                        name={col.name}
                        required={index === 0}
                        type={
                          ["number", "date"].includes(col.type)
                            ? col.type
                            : "text"
                        }
                        step="any"
                      />
                    </label>
                  ))}
                  <Button
                    variant="outline"
                    className="justify-self-start"
                    type="submit"
                  >
                    Add record
                  </Button>
                </form>
              </Section>
            )}
          </>
        );
      }}
    </Workspace>
  );
}
