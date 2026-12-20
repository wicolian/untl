import { stockSpec, StockCounter } from "./Stock";
import ComponentView from "./ui/ComponentView";
import { unpackSpec } from "./ui/manifest";
import { useEffect, useRef, useState } from "react";
import { clipUnits, utf8Size } from "./text";
import {
  CHECK_PARENT_TIMEOUT_MS,
  checkTimeoutFailure,
  isFrameReady,
  readCheckResult,
  type CheckResult,
} from "./appcheck";
import { documentFor, MAX_INPUT, MAX_STATE, type PreviewTables } from "./frameBoot";
import { FRAME_ALLOW, FRAME_SANDBOX } from "./framePolicy";
import { RecordsController, type FrameRecords } from "./liveRecords";
import "./check.css";
import type { SharedState, Snapshot } from "./v2types";

export const RUN_IN_PREVIEW = "Launch to run this server action.";

/** Live tables and server functions for the frame. Missing in the editor preview. */
export type FrameData = {
  read(table: string): Promise<readonly Record<string, unknown>[]>;
  call(fn: string, input: Record<string, unknown>, extras?: ActionExtras): Promise<unknown>;
};

/** What a named action may ask for besides its input: a reason and a confirm mark. */
export type ActionExtras = { reason?: string; confirmed?: boolean };

function plainObject(bytes: string, limit: number, label: string) {
  if (utf8Size(bytes) > limit) throw Error(label + " is too large.");
  const value = JSON.parse(bytes);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error(label + " must be a JSON object.");
  return value as Record<string, unknown>;
}

export default function Frame(props: FrameProps) {
  let spec;
  try {
    const stock = stockSpec(props.html);
    if (stock) return <StockCounter key={props.html} {...props} spec={stock} />;
    spec = unpackSpec(props.html);
  } catch {
    return (
      <div className="studio-frame registry rg-error" role="alert">
        This component layout is invalid. Check the skill or generate a new one.
      </div>
    );
  }
  if (spec) return <ComponentView spec={spec} {...props} />;
  return <DocumentFrame {...props} onSave={props.onPreviewState ?? props.onSave} />;
}
type FrameProps = Parameters<typeof DocumentFrame>[0] & {
  onPreviewState?: (state: SharedState) => Promise<void>;
};
function DocumentFrame({
  html,
  scope,
  initial = {},
  server = false,
  onSave,
  onRun,
  onFault,
  check = false,
  onChecked,
  records,
  data,
  onAsk,
  onListen,
  assist,
  preview,
  onPreviewSave,
  onHeight,
  user,
  people,
  height,
  rowsScoped,
  signInAt,
}: {
  onFault?: (info: string, message: string) => void;
  html: string;
  scope: Snapshot;
  initial?: SharedState;
  // True when the app has a server action: raw saves are refused.
  server?: boolean;
  onSave?: (v: SharedState) => Promise<void>;
  // Missing in preview: untrusted server code never runs in this browser.
  onRun?: (
    input: Record<string, unknown>,
  ) => Promise<{ state: SharedState; output: unknown }>;
  // Run the first-seconds check once on this load. `check` also hides the
  // frame at 390 px wide while a check is in progress.
  check?: boolean;
  onChecked?: (result: CheckResult) => void;
  // Records and AI steps bridge. Missing for apps that do not use records.
  records?: FrameRecords;
  // App tables and server functions. Missing in preview and for apps without them.
  data?: FrameData;
  // A draft's declared tables and functions, run in memory inside this frame
  // so its preview shows sample rows without publishing.
  preview?: PreviewTables;
  onPreviewSave?: (bytes: string) => Promise<void>;
  // The app's assistant, called from window.untl.ask inside the sandbox.
  onAsk?: (question: string) => Promise<{ answer: string; actions: unknown[] }>;
  // Voice input, called from window.untl.listen inside the sandbox.
  onListen?: () => Promise<{ text: string; language: string }>;
  assist?: boolean;
  // The sandbox reports its content height so an embedded host can follow it.
  onHeight?: (height: number) => void;
  // The signed-in person: on the app's own subdomain, or the workspace member
  // opening a workspace-shared app. Shown as untl.user.
  user?: { id: string; email: string; name?: string; role?: string } | null;
  // The people who can open this app (workspace or owner sharing only). Shown
  // as untl.people. Absent for public links, so a guest never sees a list.
  people?: { id: string; name: string; email: string; role: string }[] | null;
  height?: number;
  // Plain share link: a row rule hides rows from this signed-out visitor, and
  // the app's own address where they can sign in, when it has one.
  rowsScoped?: boolean;
  signInAt?: string;
}) {
  const el = useRef<HTMLIFrameElement>(null);
  const save = useRef(onSave);
  save.current = onSave;
  const run = useRef(onRun);
  run.current = onRun;
  const fault = useRef(onFault);
  fault.current = onFault;
  const checked = useRef(onChecked);
  checked.current = onChecked;
  const recordsCfg = useRef(records);
  recordsCfg.current = records;
  const dataCfg = useRef(data);
  dataCfg.current = data;
  const previewCfg = useRef(preview);
  previewCfg.current = preview;
  const askCfg = useRef(onAsk);
  askCfg.current = onAsk;
  const listenCfg = useRef(onListen);
  listenCfg.current = onListen;
  const assistOn = useRef(assist);
  assistOn.current = assist;
  const onHeightRef = useRef(onHeight);
  onHeightRef.current = onHeight;
  const checking = useRef(check);
  // True while the check or its automatic repair is in progress.
  const quiet = useRef(check);
  quiet.current = check;
  const [error, report] = useState("");
  // The parent remounts the frame on document/snapshot changes, never on a save.
  const [src] = useState(() =>
    documentFor(
      html,
      {
        data: scope.data,
        links: scope.links,
        state: initial,
        server,
        records: !!recordsCfg.current,
        tables: !!dataCfg.current,
        previewTables: dataCfg.current ? null : (previewCfg.current ?? null),
        assist: !!assistOn.current,
        listen: !!listenCfg.current,
        grow: !!onHeightRef.current,
        user: user || null,
        people: people || null,
        rowsScoped: rowsScoped === true,
        ...(signInAt ? { signInAt } : {}),
      },
      check,
    ),
  );
  useEffect(() => {
    const frame = el.current!;
    let port: MessagePort | undefined;
    // Use the existing private channel without replacing srcdoc and losing
    // a partially filled form.
    const syncMode = () => port?.postMessage({
      kind: "studio-mode",
      dark: document.documentElement.dataset.mode === "dark",
    });
    const mode = frame.closest(".studio-stage") ? new MutationObserver(syncMode) : null;
    let busy = false;
    // The boot script starts after the stripped doctype, so shift its lines back.
    const offset =
      src.split("\n").length -
      html.replace(/^\s*<!doctype html>/i, "").split("\n").length;
    let timer: number | undefined;
    if (checking.current) {
      // A frame stuck in an endless loop cannot send its own timeout.
      timer = window.setTimeout(() => {
        if (!checking.current) return;
        checking.current = false;
        checked.current?.({
          ok: false,
          failure: checkTimeoutFailure(),
        });
      }, CHECK_PARENT_TIMEOUT_MS);
    }
    let controller: RecordsController | undefined;
    function start(e: MessageEvent) {
      if (
        port ||
        !isFrameReady(e, frame.contentWindow) ||
        !e.ports[0]
      )
        return;
      port = e.ports[0];
      if (mode) {
        mode.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
        syncMode();
      }
      if (recordsCfg.current) {
        controller = new RecordsController(recordsCfg.current, (message) => {
          try {
            port?.postMessage(message);
          } catch {}
        });
        controller.start();
      }
      port.onmessage = async ({ data: m }) => {
        if (m?.kind === "preview-save" && typeof m.id === "string") {
          if (!dataCfg.current && previewCfg.current?.persist && typeof m.bytes === "string")
            await onPreviewSave?.(m.bytes);
          port?.postMessage({ id: m.id, kind: "preview-save" });
          return;
        }
        if (
          controller &&
          m &&
          typeof m === "object" &&
          m.kind === "records"
        ) {
          if (m.op === "use" && m.id === undefined) controller.markUsed();
          else if (m.op === "connect" && typeof m.name === "string") controller.connect(m.name);
          else if (typeof m.id === "string") controller.handle(m);
          return;
        }
        if (
          m &&
          typeof m === "object" &&
          (m.kind === "table" || m.kind === "call")
        ) {
          const kind = m.kind;
          const reply = (error?: string, payload?: Record<string, unknown>) =>
            port?.postMessage({ id: m.id, kind, error, ...payload });
          try {
            if (!dataCfg.current)
              throw Error(
                kind === "call"
                  ? "Launch the app to run its server functions."
                  : "Launch the app to load its tables.",
              );
            if (kind === "table") {
              if (m.op !== "read" || typeof m.table !== "string")
                throw Error("Name the table to read.");
              const rows = await dataCfg.current.read(m.table);
              reply(undefined, { rows });
            } else {
              if (m.op !== "call" || typeof m.fn !== "string")
                throw Error("Name the server function to call.");
              let input: unknown = {};
              try {
                input = typeof m.input === "string" ? JSON.parse(m.input) : m.input;
              } catch {
                throw Error("Function input must be plain JSON.");
              }
              if (!input || typeof input !== "object" || Array.isArray(input))
                throw Error("Function input must be a plain object.");
              const extras: ActionExtras = {};
              if (typeof m.reason === "string") extras.reason = m.reason;
              if (m.confirmed === true) extras.confirmed = true;
              const output = await dataCfg.current.call(
                m.fn,
                input as Record<string, unknown>,
                extras,
              );
              reply(undefined, { output: output === undefined ? null : output });
            }
          } catch (err) {
            reply(
              err instanceof Error && err.message
                ? err.message
                : "The server could not complete this request.",
            );
          }
          return;
        }
        if (
          m &&
          typeof m === "object" &&
          m.kind === "height" &&
          typeof m.height === "number"
        ) {
          onHeightRef.current?.(Math.min(8000, Math.max(120, Math.round(m.height))));
          return;
        }
        if (m && typeof m === "object" && m.kind === "assist") {
          const reply = (error?: string, payload?: Record<string, unknown>) =>
            port?.postMessage({ id: m.id, kind: "assist", error, ...payload });
          try {
            if (!askCfg.current)
              throw Error("The assistant is not on in this app.");
            const result = await askCfg.current(String(m.question || ""));
            reply(undefined, {
              answer: result.answer,
              actions: result.actions,
            });
          } catch (err) {
            reply(
              err instanceof Error && err.message
                ? err.message
                : "The assistant could not answer. Try again.",
            );
          }
          return;
        }
        if (m && typeof m === "object" && m.kind === "listen") {
          const reply = (error?: string, payload?: Record<string, unknown>) =>
            port?.postMessage({ id: m.id, kind: "listen", error, ...payload });
          try {
            if (!listenCfg.current) throw Error("Voice is not on in this app.");
            const result = await listenCfg.current();
            reply(undefined, { text: result.text, language: result.language });
          } catch (err) {
            reply(
              err instanceof Error && err.message
                ? err.message
                : "Voice could not record. Try again.",
            );
          }
          return;
        }
        if (m && typeof m === "object" && "check" in m) {
          if (!checking.current) return;
          const result = readCheckResult(m.check, offset);
          if (!result) return;
          checking.current = false;
          if (timer !== undefined) window.clearTimeout(timer);
          checked.current?.(result);
          return;
        }
        if (typeof m?.error === "string") {
          // Rejections are reported only through the check result, never as faults.
          if (m.rejection === true) return;
          const message = clipUnits(m.error, 180);
          const line = Number.isInteger(m.line)
            ? Math.max(1, m.line - offset)
            : 0;
          const kind =
            m.rejection === true
              ? "Unhandled rejection"
              : [
                    "TypeError",
                    "ReferenceError",
                    "SyntaxError",
                    "RangeError",
                  ].includes(m.kind)
                ? m.kind
                : "Runtime error";
          const info =
            m.rejection === true
              ? "Unhandled promise rejection" +
                (message ? ": " + message : "") +
                ". Inspect and fix the failing script."
              : kind +
                " near line " +
                line +
                " of the document" +
                (message ? ": " + message : "") +
                ". Inspect and fix the failing script.";
          // While the check is open, the check message carries the failure.
          if (checking.current) return;
          if (!fault.current) report("App error. " + message);
          fault.current?.(info, message);
          return;
        }
        if (!Number.isInteger(m?.id) || typeof m.bytes !== "string") return;
        const kind = m.kind === "run" ? "run" : "save";
        const reply = (error?: string, bytes?: string) =>
          port?.postMessage({ id: m.id, error, bytes });
        if (busy) {
          reply(
            kind === "run"
              ? "Another action is running. Try again."
              : "Save in progress. Try again.",
          );
          return;
        }
        busy = true;
        try {
          if (kind === "run") {
            const input = plainObject(m.bytes, MAX_INPUT, "Action input");
            if (!run.current) throw Error(RUN_IN_PREVIEW);
            const result = await run.current(input);
            reply(undefined, JSON.stringify(result));
          } else {
            if (server)
              throw Error(
                "This app saves through its server action. Use untl.run(input).",
              );
            const state = plainObject(m.bytes, MAX_STATE, "Saved data");
            await save.current?.(state);
            reply();
          }
          report("");
        } catch (err) {
          const message =
            err instanceof SyntaxError
              ? "The app sent data that is not JSON."
              : (err as Error).message;
          reply(message);
          // Untl bridge refusals during the check or its repair are not app faults.
          if (!quiet.current) report(message);
        } finally {
          busy = false;
        }
      };
    }
    window.addEventListener("message", start);
    frame.srcdoc = src;
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("message", start);
      mode?.disconnect();
      controller?.stop();
      port?.close();
    };
  }, [src, html, server]);
  return (
    <div className={"studio-frame" + (check ? " is-checking" : "")}>
      {error && (
        <div className="studio-warning" role="alert">
          {error.startsWith("App error. ") ? (
            <>
              <strong>The preview stopped working.</strong> Something in the app
              failed while it ran. Describe what you see in the chat and ask for a
              fix.
              <details>
                <summary>What failed</summary>
                {error.slice(11)}
              </details>
            </>
          ) : (
            error
          )}
        </div>
      )}
      <iframe
        title="Generated app"
        ref={el}
        style={
          height
            ? { height: Math.min(8000, Math.max(120, height)) + "px" }
            : undefined
        }
        sandbox={FRAME_SANDBOX}
        referrerPolicy="no-referrer"
        allow={FRAME_ALLOW}
      />
    </div>
  );
}
