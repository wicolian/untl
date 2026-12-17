import { stockSpec, StockCounter } from "./Stock";
import ComponentView from "./ui/ComponentView";
import { unpackSpec } from "./ui/manifest";
import { useEffect, useRef, useState } from "react";
import { clipUnits, utf8Size } from "./text";
import type { SharedState, Snapshot } from "./v2types";

export const RUN_IN_PREVIEW = "Launch to run this server action.";
const MAX_STATE = 256000;
const MAX_INPUT = 32000;

// Only pass an explicit data projection into the frame. No cookies, links, keys or host requests.
function documentFor(
  html: string,
  initial: Snapshot & { state: SharedState; server: boolean },
) {
  const encoded = JSON.stringify(JSON.stringify(initial)).replaceAll(
    "<",
    "\\u003c",
  );
  const boot = `<!doctype html><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'">
 <meta name="referrer" content="no-referrer"><script>
 (()=>{
 const {data,links,state,server}=JSON.parse(${encoded});
 function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v)}return v}
 let current=state;
 document.addEventListener("submit",event=>event.preventDefault(),true);
 const channel=new MessageChannel(), port=channel.port1, pending=new Map();
 let seq=0;
 port.onmessage=({data:m})=>{const req=pending.get(m&&m.id); if(!req)return;pending.delete(m.id);
 if(typeof m.error==='string'){req.reject(new Error(m.error));return}
 if(req.run){let r;try{r=JSON.parse(m.bytes)}catch{req.reject(new Error('The server sent an unreadable reply.'));return}
 current=r.state;req.resolve(r.output);return}
 current=req.next;req.resolve(current)};
 const send=(kind,bytes,req)=>{const id=++seq;pending.set(id,req);port.postMessage({id,kind,bytes});
 setTimeout(()=>{if(pending.delete(id))req.reject(new Error(kind==='run'?'The server did not answer. Try again.':'Save timed out. Reload before editing.'))},20000)};
 const save=next=>new Promise((resolve,reject)=>{
 if(server)throw Error('This app saves through its server action. Call await untl.run(input).');
 const bytes=JSON.stringify(next);
 if(!next||typeof next!=='object'||Array.isArray(next)||!bytes||new TextEncoder().encode(bytes).length>${MAX_STATE})throw Error('Keep saved state under 256 KB.');
 send('save',bytes,{resolve,reject,next:JSON.parse(bytes)});
 });
 const run=input=>new Promise((resolve,reject)=>{
 let bytes;try{bytes=JSON.stringify(input)}catch{throw Error('untl.run takes plain JSON.')}
 if(!input||typeof input!=='object'||Array.isArray(input)||!bytes||new TextEncoder().encode(bytes).length>${MAX_INPUT})throw Error('untl.run takes a plain object under 32 KB.');
 send('run',bytes,{resolve,reject,run:true});
 });
 Object.defineProperty(window,'untl',{value:Object.freeze({data:freeze(data),links:freeze(links),get state(){return current},server,save,run})});
 parent.postMessage('untl:ready','*',[channel.port2]);
 window.addEventListener('error',e=>port.postMessage({error:Array.from(String(e.message)).slice(0,180).join(''),line:e.lineno,kind:e.error?.name}));
 })();
 </script>`;
  return boot + html.replace(/^\s*<!doctype html>/i, "");
}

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
  return <DocumentFrame {...props} />;
}
type FrameProps = Parameters<typeof DocumentFrame>[0];
function DocumentFrame({
  html,
  scope,
  initial = {},
  server = false,
  onSave,
  onRun,
  onFault,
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
}) {
  const el = useRef<HTMLIFrameElement>(null);
  const save = useRef(onSave);
  save.current = onSave;
  const run = useRef(onRun);
  run.current = onRun;
  const fault = useRef(onFault);
  fault.current = onFault;
  const [error, report] = useState("");
  // The parent remounts the frame on document/snapshot changes, never on a save.
  const [src] = useState(() =>
    documentFor(html, {
      data: scope.data,
      links: scope.links,
      state: initial,
      server,
    }),
  );
  useEffect(() => {
    const frame = el.current!;
    let port: MessagePort | undefined;
    let busy = false;
    function start(e: MessageEvent) {
      if (
        port ||
        e.source !== frame.contentWindow ||
        e.origin !== "null" ||
        e.data !== "untl:ready" ||
        !e.ports[0]
      )
        return;
      port = e.ports[0];
      port.onmessage = async ({ data: m }) => {
        if (typeof m?.error === "string") {
          const message = clipUnits(m.error, 180);
          if (!fault.current) report("App error. " + message);
          const kind = [
            "TypeError",
            "ReferenceError",
            "SyntaxError",
            "RangeError",
          ].includes(m.kind)
            ? m.kind
            : "Runtime error";
          const lines = src.split("\n").length - html.split("\n").length;
          const line = Number.isInteger(m.line)
            ? Math.max(1, m.line - lines)
            : 0;
          fault.current?.(
            kind +
              " near line " +
              line +
              " of the document" +
              (message ? ": " + message : "") +
              ". Inspect and fix the failing script.",
            message,
          );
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
          report(message);
        } finally {
          busy = false;
        }
      };
    }
    window.addEventListener("message", start);
    frame.srcdoc = src;
    return () => {
      window.removeEventListener("message", start);
      port?.close();
    };
  }, [src, html, server]);
  return (
    <div className="studio-frame">
      {error && (
        <div className="studio-warning" role="alert">
          {error}
        </div>
      )}
      <iframe
        title="Generated app"
        ref={el}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      />
    </div>
  );
}
