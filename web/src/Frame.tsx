import { useEffect, useRef, useState } from "react";
import type { SharedState, Snapshot } from "./v2types";

// Only pass an explicit data projection into the frame. No cookies, links, keys or host requests.
function documentFor(html: string, initial: Snapshot & { state: SharedState }) {
  const encoded = JSON.stringify(JSON.stringify(initial)).replaceAll(
    "<",
    "\\u003c",
  );
  const boot = `<!doctype html><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'">
 <meta name="referrer" content="no-referrer"><script>
 (()=>{
 const {data,links,state}=JSON.parse(${encoded});
 function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v)}return v}
 let current=state;
 document.addEventListener("submit",event=>event.preventDefault(),true);
 const channel=new MessageChannel(), port=channel.port1, pending=new Map();
 let seq=0;
 port.onmessage=({data:m})=>{const req=pending.get(m.id); if(!req)return;pending.delete(m.id);
 if(m.error)req.reject(new Error(m.error));else {current=req.next;req.resolve(current)}};
 const save=next=>new Promise((resolve,reject)=>{
 const bytes=JSON.stringify(next);
 if(!next||typeof next!=='object'||Array.isArray(next)||!bytes||bytes.length>256000)throw Error('Keep saved state under 256 KB.');
 const id=++seq; pending.set(id,{resolve,reject,next:JSON.parse(bytes)});port.postMessage({id,bytes});
 setTimeout(()=>{if(pending.delete(id))reject(new Error('Save timed out. Reload before editing.'))},20000)
 });
 Object.defineProperty(window,'untl',{value:Object.freeze({data:freeze(data),links:freeze(links),get state(){return current},save})});
 parent.postMessage('untl:ready','*',[channel.port2]);
 window.addEventListener('error',e=>port.postMessage({error:String(e.message).slice(0,180),line:e.lineno,kind:e.error?.name}));
 })();
 </script>`;
  return boot + html.replace(/^\s*<!doctype html>/i, "");
}

export default function Frame({
  html,
  scope,
  initial = {},
  onSave,
  onFault,
}: {
  onFault?: (info: string) => void;
  html: string;
  scope: Snapshot;
  initial?: SharedState;
  onSave?: (v: SharedState) => Promise<void>;
}) {
  const el = useRef<HTMLIFrameElement>(null);
  const save = useRef(onSave);
  save.current = onSave;
  const fault = useRef(onFault);
  fault.current = onFault;
  const [error, report] = useState("");
  // The parent remounts the frame on document/snapshot changes, never on a save.
  const [src] = useState(() =>
    documentFor(html, { data: scope.data, links: scope.links, state: initial }),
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
          report("App error. " + m.error.slice(0, 180));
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
              " of the document. Inspect and fix the failing script.",
          );
          return;
        }
        if (!Number.isInteger(m?.id) || typeof m.bytes !== "string") return;
        const reply = (error?: string) =>
          port?.postMessage({ id: m.id, error });
        if (busy) {
          reply("Save in progress. Try again.");
          return;
        }
        busy = true;
        try {
          if (m.bytes.length > 256000)
            throw Error("Saved data must be under 256 KB.");
          const state = JSON.parse(m.bytes);
          if (!state || typeof state !== "object" || Array.isArray(state))
            throw Error("Invalid app data.");
          await save.current?.(state);
          reply();
          report("");
        } catch (err) {
          const message = (err as Error).message;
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
  }, [src, html]);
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
