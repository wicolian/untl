import { Select } from "@/ui/Select";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  LockKeyhole,
  Monitor,
  RefreshCw,
  Smartphone,
} from "lucide-react";
import { api, ApiError } from "./api";
import Frame from "./Frame";
import { NexusLimit, nexusLimit } from "./NexusLimit";
import type {
  AppRun,
  ProviderConfig,
  Selection,
  SharedState,
  Snapshot,
} from "./v2types";
import type { AccessPlan } from "./Assignments";
import "./rehearsal.css";
import { closeDialog, openDialog } from "./dialog";

export type Candidate = {
  retentionDays?: number;
  title: string;
  server: string;
  html: string;
  selection: Selection[];
  accessPlan?: AccessPlan;
  embedOrigin?: string;
  customDomain?: boolean;
  deadline: number;
  productVersions: Record<string, number>;
  shareWith?: "workspace" | "owner";
};
type Step = { hash: string; schema: string };
type Result = {
  projection: Snapshot;
  state: SharedState;
  output: unknown;
  steps: Step[];
  check?: string;
  expiresAt?: number;
  revision: string;
};
type Input = Record<string, unknown>;
type Session = { result: Result; inputs: Input[] };
type Proposal = {
  server: string;

  model: string;
  tokens: number;
};
type Props = {
  original: Candidate;
  config: ProviderConfig;
  canRepair: boolean;
  provider: string;
  onBack: () => void;
  onAddKey: () => void;
  launch: (app: AppRun) => void;
};

async function runTest(
  app: Candidate,
  index: number,
  inputs: Input[],
  expected?: Step[],
) {
  return api<Result>("/api/apps/rehearse", { app, index, inputs, expected });
}
function Access({ scope }: { scope: Snapshot }) {
  const sets = Object.entries(scope.data);
  return (
    <details
      className="verify-scope"
      open={sets.length > 0 && sets.length <= 2}
    >
      <summary>
        {sets.length
          ? sets.length +
            " connected " +
            (sets.length === 1 ? "dataset" : "datasets")
          : "No attached data"}
      </summary>
      {sets.map(([name, rows]) => (
        <div key={name}>
          <strong>
            {name} · {rows.length} {rows.length === 1 ? "row" : "rows"}
          </strong>
          <p>{Object.keys(rows[0] ?? {}).join(", ")}</p>
        </div>
      ))}
      {scope.links.map((e, i) => (
        <p key={i}>
          {e.from}.{e.fromField} → {e.to}.{e.toField}
        </p>
      ))}
    </details>
  );
}
export default function Rehearsal({
  original,
  config,
  canRepair,
  provider,
  onBack,
  onAddKey,
  launch,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [app, setApp] = useState(original);
  const [index, pick] = useState(0);
  const [phone, resize] = useState(false);
  const [session, setSession] = useState<Session>();
  const [checks, save] = useState<Record<number, string>>({});
  const [problem, fail] = useState("");
  const [busy, working] = useState("");
  const [fixture, edit] = useState("{}");
  const [failed, remember] = useState<Input[]>();
  const [proposal, propose] = useState<Proposal>();
  const [used, spend] = useState(false);
  const [repaired, replace] = useState(false);
  const [fault, report] = useState("");
  const [limit, setLimit] = useState("");
  const [reset, remount] = useState(0);
  const [approval, approve] = useState(false);
  const lock = useRef(false);
  const revision = useRef("");
  const people = app.accessPlan?.assignments;
  const count = people?.length ?? 1;
  const server = !!app.server;
  const ids = Array.from({ length: count }, (_, i) => checks[i]);
  const ready = ids.filter(Boolean).length;
  const complete =
    !!session && ready === count && !fault && !problem && !proposal;
  const inputs = session?.inputs ?? [];
  const withhold = () => {
    save((prev) => {
      const copy = { ...prev };
      delete copy[index];
      return copy;
    });
    approve(false);
  };
  useEffect(() => {
    const el = dialog.current!;
    openDialog(el);
    return () => closeDialog(el);
  }, []);
  useEffect(() => {
    let current = true;
    setSession(undefined);
    fail("");
    report("");
    remember(undefined);
    edit("{}");
    approve(false);
    working("Opening private view…");
    lock.current = true;
    runTest(app, index, [])
      .then((result) => {
        if (!current) return;
        if (revision.current && revision.current !== result.revision) save({});
        revision.current = result.revision;
        setSession({ result, inputs: [] });
      })
      .catch((e) => {
        if (current) {
          fail(e.message);
          if (server && e instanceof ApiError && e.status === 422) remember([]);
        }
      })
      .finally(() => {
        if (current) {
          working("");
          lock.current = false;
        }
      });
    return () => {
      current = false;
    };
  }, [app, index, reset]);

  function select(i: number) {
    if (lock.current) return;
    setSession(undefined);
    setLimit("");
    pick(i);
    propose(undefined);
  }
  function restart() {
    if (lock.current) return;
    withhold();
    propose(undefined);
    setSession(undefined);
    setLimit("");
    remount((n) => n + 1);
  }
  async function play(next: Input[], compare = false) {
    if (lock.current || proposal || fault)
      throw Error("Finish the current check first.");
    if (next.length > 3) {
      const limit = "Replay these three actions or reset the test.";
      fail(limit);
      withhold();
      throw Error(limit);
    }
    lock.current = true;
    working(compare ? "Comparing replay…" : "Testing privately…");
    fail("");
    setLimit("");
    remember(undefined);
    withhold();
    try {
      const result = await runTest(
        app,
        index,
        next,
        compare ? session?.result.steps : undefined,
      );
      if (result.revision !== revision.current) {
        save({});
        throw Error("The data changed. Reset the test before continuing.");
      }
      setSession({ inputs: next, result });
      return { output: result.output, state: result.state };
    } catch (e) {
      fail((e as Error).message);
      if (server && e instanceof ApiError && e.status === 422) remember(next);
      throw e;
    } finally {
      working("");
      lock.current = false;
    }
  }
  async function submitFixture() {
    let input: unknown;
    try {
      input = JSON.parse(fixture);
    } catch {
      fail("Use a JSON object for the test input.");
      return;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      fail("Use a JSON object for the test input.");
      return;
    }
    await play([...inputs, input as Input]).catch(() => {});
  }
  async function repair() {
    if (!failed || used || lock.current) return;
    spend(true);
    lock.current = true;
    working("Checking one repair…");
    fail("");
    setLimit("");
    try {
      const patch = await api<{
        server: string;
        model: string;
        tokens: number;
      }>("/api/generate", {
        ...config,
        selection: [],
        previousServer: app.server,
        repairAction: true,
        prompt:
          "The isolated action failed to validate or did not produce an object state and a successful object output. Repair only the execution error.",
      });
      const candidate = { ...app, server: patch.server };
      const result = await runTest(candidate, index, failed);
      if (
        session &&
        session.result.steps.some(
          (s, i) =>
            s.hash !== result.steps[i]?.hash ||
            s.schema !== result.steps[i]?.schema,
        )
      )
        throw Error(
          "The repair changed an earlier result. The previous action is still in place.",
        );
      withhold();
      propose(patch);
    } catch (e) {
      const blocked = nexusLimit(e);
      if (blocked) {
        setLimit(blocked.message);
        spend(false);
      } else fail((e as Error).message + " Your current action is unchanged.");
    } finally {
      working("");
      lock.current = false;
    }
  }
  async function publish() {
    if (!complete || !approval || lock.current) return;
    lock.current = true;
    working("Launching…");
    try {
      launch(await api<AppRun>("/api/apps", { ...app, checks: ids }));
    } catch (e) {
      fail((e as Error).message);
      save({});
      approve(false);
    } finally {
      lock.current = false;
      working("");
    }
  }
  const result = session?.result;
  const checked = !!checks[index];
  const disabled = !!busy || !!fault || !!proposal;
  function accept() {
    if (!result?.check || disabled || problem) return;
    save((prev) => ({ ...prev, [index]: result.check! }));
    const next = ids.findIndex((v, i) => i !== index && !v);
    if (next >= 0) select(next);
  }
  return (
    <dialog
      ref={dialog}
      className="verify-dialog"
      aria-label="Private rehearsal"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onBack();
      }}
    >
      <div className="verify-header">
        <button className="studio-tool" onClick={onBack} disabled={!!busy}>
          <ArrowLeft />
          Back
        </button>
        <div>
          <small>
            <LockKeyhole size={13} />
            Private rehearsal
          </small>
          <h2>{app.title}</h2>
        </div>
        <div className="verify-devices">
          <button
            type="button"
            aria-pressed={!phone}
            aria-label="Desktop preview"
            onClick={() => resize(false)}
          >
            <Monitor size={17} />
          </button>
          <button
            type="button"
            aria-pressed={phone}
            aria-label="Phone preview"
            onClick={() => resize(true)}
          >
            <Smartphone size={17} />
          </button>
        </div>
      </div>
      <div className="verify-grid">
        <div className="verify-stage">
          <div className={"verify-page" + (phone ? " phone" : "")}>
            {result ? (
              <Frame
                key={index + "-" + reset}
                html={app.html}
                scope={result.projection}
                initial={result.state}
                server={server}
                onFault={(message) => {
                  report(message);
                  withhold();
                }}
                onRun={server ? (input) => play([...inputs, input]) : undefined}
              />
            ) : (
              <p role="status">
                {busy ||
                  "Preview unavailable. Check the action and access settings."}
              </p>
            )}
          </div>
        </div>
        <aside>
          {people ? (
            <label>
              Preview as
              <Select
                disabled={!!busy || !!proposal}
                value={index}
                onValueChange={(nextValue) => select(+nextValue)}
              >
                {people.map((p, i) => (
                  <option key={p.member} value={i}>
                    {checks[i] ? "✓ " : ""}
                    {p.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <h3>Anyone with the link</h3>
          )}
          {app.customDomain && (
            <p>
              Custom site <strong>{app.embedOrigin}</strong>
            </p>
          )}
          {result && <Access scope={result.projection} />}
          <p>Test changes stay private. The live app starts empty.</p>
          {!!server && result && (
            <section>
              <div className="verify-line">
                <h3>Action test</h3>
                <button className="u-link" disabled={!!busy} onClick={restart}>
                  Reset
                </button>
              </div>
              <p>
                {inputs.length === 0
                  ? "Try an action in the app, then replay it here to compare the results."
                  : inputs.length +
                    " of 3 test actions. Replay checks every result and its structure."}
              </p>
              <details>
                <summary>Test with JSON</summary>
                <textarea
                  aria-label="Test input"
                  value={fixture}
                  onChange={(e) => edit(e.target.value)}
                  spellCheck={false}
                />
                <button
                  className="studio-tool"
                  disabled={disabled || inputs.length >= 3}
                  onClick={submitFixture}
                >
                  Run test
                </button>
              </details>
              {inputs.length > 0 && (
                <>
                  <details>
                    <summary>Last output and state</summary>
                    <pre>
                      {JSON.stringify(
                        { output: result.output, state: result.state },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                  <button
                    disabled={disabled}
                    className="studio-tool"
                    onClick={() => play(inputs, true).catch(() => {})}
                  >
                    <RefreshCw />
                    Replay and compare
                  </button>
                </>
              )}
            </section>
          )}
          {fault && <p role="alert">{fault}</p>}
          {problem && <p role="alert">{problem}</p>}
          {limit && (
            <NexusLimit
              message={`${limit} Your current action is unchanged.`}
              offer={["keys"]}
              onPath={onAddKey}
              close={() => setLimit("")}
            />
          )}
          {failed && canRepair && !used && !busy && (
            <div>
              <p>
                Send just the action code and failure category to {provider}.
                Test inputs, rows and results stay out of the request.
              </p>
              <button className="studio-tool" onClick={repair}>
                Try one repair
              </button>
            </div>
          )}
          {proposal && (
            <div>
              <strong>Repair passed the failed step</strong>
              <p>
                {proposal.model} · {proposal.tokens} tokens. Review the proposed
                code. All views must be checked again.
              </p>
              <details>
                <summary>Original action</summary>
                <pre>{app.server}</pre>
              </details>
              <details>
                <summary>Proposed action</summary>
                <pre>{proposal.server}</pre>
              </details>
              <button
                className="studio-tool"
                onClick={() => {
                  setApp({ ...app, server: proposal.server });
                  save({});
                  replace(true);
                  propose(undefined);
                  setSession(undefined);
                  revision.current = "";
                }}
              >
                Use repair and retest
              </button>
              <button
                className="u-link"
                onClick={() => {
                  propose(undefined);
                  fail("Repair discarded. The original action is unchanged.");
                }}
              >
                Discard repair
              </button>
            </div>
          )}
          {repaired && (
            <button
              className="u-link"
              disabled={!!busy}
              onClick={() => {
                setApp(original);
                replace(false);
                save({});
                setSession(undefined);
                revision.current = "";
              }}
            >
              Restore original action
            </button>
          )}
          {busy && <p role="status">{busy}</p>}
          {!busy && !problem && !fault && result?.check && (
            <p className="verify-pass" role="status">
              <Check size={15} />
              {server ? "Replay matched" : "View prepared"}
            </p>
          )}
          {!result && !busy && !proposal && (
            <button className="u-link" onClick={restart}>
              Try again
            </button>
          )}
          <div className="verify-bottom">
            <small>
              {ready} of {count} views reviewed
            </small>
            {!checked && (
              <button
                className="u-primary"
                disabled={disabled || !!problem || !result?.check}
                onClick={accept}
              >
                Confirm this view <ArrowRight size={15} />
              </button>
            )}
            {complete && (
              <>
                <label className="verify-consent">
                  <input
                    type="checkbox"
                    checked={approval}
                    onChange={(e) => approve(e.target.checked)}
                  />
                  I approve this version and the access shown.
                </label>
                <button
                  className="u-primary"
                  disabled={!approval || disabled}
                  onClick={publish}
                >
                  Approve and launch
                </button>
              </>
            )}
          </div>
        </aside>
      </div>
    </dialog>
  );
}
