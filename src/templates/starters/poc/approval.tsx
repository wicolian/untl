import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, StatusDot } from "@/kit/layout";
import { readTable, type TableRow } from "@/lib/untl";
import { Empty, Workspace } from "./Workspace";

type Request = TableRow & {
  title: string;
  requester: string;
  created: string;
  amount?: number;
  detail?: string;
  status: string;
};
type Decision = TableRow & { request: string; reason: string; by: string };

async function load() {
  const [requests, decisions] = await Promise.all([
    readTable<Request>("requests"),
    readTable<Decision>("decisions"),
  ]);
  return {
    requests: [...requests].sort((a, b) => b.created.localeCompare(a.created)),
    decisions,
  };
}

export default function App() {
  const [adding, setAdding] = useState(false);
  const [selected, select] = useState("");
  return (
    <Workspace load={load}>
      {({ requests, decisions }, { manager, run }) => {
        if (adding)
          return (
            <Section title="New request">
              <form
                className="grid gap-5 rounded-xl border bg-card p-5 [&_label]:grid [&_label]:gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const input = Object.fromEntries(
                    new FormData(e.currentTarget),
                  );
                  if (
                    await run(
                      "submit_request",
                      input,
                      "Request submitted for review.",
                    )
                  )
                    setAdding(false);
                }}
              >
                <label>
                  What do you need?
                  <Input autoFocus required name="title" maxLength={120} />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label>
                    Your name
                    <Input name="requester" required maxLength={80} />
                  </label>
                  <label>
                    Amount, if any
                    <Input name="amount" type="number" min="0" step="any" />
                  </label>
                </div>
                <label>
                  Details
                  <Textarea name="detail" maxLength={1000} />
                </label>
                <div className="flex gap-2">
                  <Button type="submit">Submit request</Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setAdding(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Section>
          );
        return (
          <Section
            title="Requests"
            count={requests.length}
            actions={
              <Button
                onClick={() => {
                  select("");
                  setAdding(true);
                }}
              >
                <Plus />
                New request
              </Button>
            }
          >
            {!requests.length ? (
              <Empty
                title="No requests yet"
                manager={manager}
                hint="Choose New request to submit the first one."
                action="Load sample requests"
                onLoad={() => run("load_sample", {}, "Sample requests loaded.")}
              />
            ) : (
              <ul className="divide-y rounded-xl border bg-card">
                {requests.map((r) => {
                  const decision = decisions.find((d) => d.request === r.id);
                  const pending = r.status === "pending";
                  return (
                    <li className="p-5" key={r.id}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 basis-48 space-y-1">
                          <h3 className="text-base font-semibold tracking-tight">
                            {r.title}
                          </h3>
                          {r.detail && (
                            <p className="text-muted-foreground">{r.detail}</p>
                          )}
                          <p className="flex flex-wrap gap-x-3 gap-y-1 pt-2 text-xs text-muted-foreground">
                            <span>{r.requester}</span>
                            <time dateTime={r.created}>
                              {r.created.slice(0, 10)}
                            </time>
                            {r.amount != null && (
                              <span>Amount {r.amount.toLocaleString()}</span>
                            )}
                          </p>
                          {decision && (
                            <p className="pt-2">
                              Reviewed by {decision.by}
                              {decision.reason && `: ${decision.reason}`}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-4">
                          <StatusDot
                            tone={
                              pending
                                ? "warning"
                                : r.status === "approved"
                                  ? "success"
                                  : "danger"
                            }
                          >
                            {pending
                              ? "Waiting"
                              : r.status === "approved"
                                ? "Approved"
                                : "Rejected"}
                          </StatusDot>
                          {manager && pending && selected !== r.id && (
                            <Button
                              variant="outline"
                              onClick={() => select(r.id)}
                            >
                              Decide
                            </Button>
                          )}
                        </div>
                      </div>
                      {manager && pending && selected === r.id && (
                        <form
                          className="mt-4 grid gap-4 border-t pt-4 [&_label]:grid [&_label]:gap-2"
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const reject =
                              (
                                e.nativeEvent as SubmitEvent
                              ).submitter?.getAttribute("value") === "reject";
                            const input = {
                              ...Object.fromEntries(
                                new FormData(e.currentTarget),
                              ),
                              request: r.id,
                            };
                            if (
                              await run(
                                reject ? "reject_request" : "approve_request",
                                input,
                                reject
                                  ? "Request rejected."
                                  : "Request approved.",
                              )
                            )
                              select("");
                          }}
                        >
                          <label>
                            Your name
                            <Input autoFocus name="by" maxLength={80} />
                          </label>
                          <label>
                            Reason (required to reject)
                            <Textarea name="reason" maxLength={500} />
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <Button type="submit" value="approve">
                              Approve
                            </Button>
                            <Button
                              type="submit"
                              value="reject"
                              variant="outline"
                            >
                              Reject
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => select("")}
                            >
                              Cancel
                            </Button>
                          </div>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        );
      }}
    </Workspace>
  );
}
