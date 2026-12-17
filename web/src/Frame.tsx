import { stockSpec, StockCounter } from "./Stock";
import ComponentView from "./ui/ComponentView";
import { unpackSpec } from "./ui/manifest";
import { useEffect, useRef, useState } from "react";
import { clipUnits, utf8Size } from "./text";
import {
  CHECK_EMPTY_WAIT_MS,
  CHECK_MAX_MS,
  CHECK_PARENT_TIMEOUT_MS,
  CHECK_SETTLE_MS,
  checkTimeoutFailure,
  isFrameReady,
  readCheckResult,
  type CheckResult,
} from "./appcheck";
import "./check.css";
import type { SharedState, Snapshot } from "./v2types";

export const RUN_IN_PREVIEW = "Launch to run this server action.";
const MAX_STATE = 256000;
const MAX_INPUT = 32000;

// Only pass an explicit data projection into the frame. No cookies, links, keys or host requests.
function documentFor(
  html: string,
  initial: Snapshot & { state: SharedState; server: boolean },
  check: boolean,
) {
  const encoded = JSON.stringify(JSON.stringify({ ...initial, check })).replaceAll(
    "<",
    "\\u003c",
  );
  const boot = `<!doctype html><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'">
 <meta name="referrer" content="no-referrer"><script>
 (()=>{
 const {data,links,state,server,check}=JSON.parse(${encoded});
 const from=Array.from, string=String, later=setTimeout;
 function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v)}return v}
 let current=state;
 document.addEventListener("submit",event=>event.preventDefault(),true);
 const channel=new MessageChannel(), port=channel.port1, pending=new Map();
 const portPost=MessagePort.prototype.postMessage.bind(port);
 const post=m=>{try{portPost(m)}catch{}};
 const bridgeErrors=new WeakSet();
 const untlError=m=>{const e=new Error(m); try{bridgeErrors.add(e)}catch{} return e};
 let seq=0;
 port.onmessage=({data:m})=>{const req=pending.get(m&&m.id); if(!req)return;pending.delete(m.id);
 if(typeof m.error==='string'){req.reject(untlError(m.error));return}
 if(req.run){let r;try{r=JSON.parse(m.bytes)}catch{req.reject(untlError('The server sent an unreadable reply.'));return}
 current=r.state;req.resolve(r.output);return}
 current=req.next;req.resolve(current)};
 const send=(kind,bytes,req)=>{const id=++seq;pending.set(id,req);post({id,kind,bytes});
 later(()=>{if(pending.delete(id))req.reject(untlError(kind==='run'?'The server did not answer. Try again.':'Save timed out. Reload before editing.'))},20000)};
 const save=next=>new Promise((resolve,reject)=>{
 if(server)throw untlError('This app saves through its server action. Call await untl.run(input).');
 let bytes; try{bytes=JSON.stringify(next)}catch{throw untlError('Keep saved state plain JSON.')}
 if(!next||typeof next!=='object'||Array.isArray(next)||!bytes||new TextEncoder().encode(bytes).length>${MAX_STATE})throw untlError('Keep saved state under 256 KB.');
 send('save',bytes,{resolve,reject,next:JSON.parse(bytes)});
 });
 const run=input=>new Promise((resolve,reject)=>{
 let bytes;try{bytes=JSON.stringify(input)}catch{throw untlError('untl.run takes plain JSON.')}
 if(!input||typeof input!=='object'||Array.isArray(input)||!bytes||new TextEncoder().encode(bytes).length>${MAX_INPUT})throw untlError('untl.run takes a plain object under 32 KB.');
 send('run',bytes,{resolve,reject,run:true});
 });
 Object.defineProperty(window,'untl',{value:Object.freeze({data:freeze(data),links:freeze(links),get state(){return current},server,save,run})});
 const clip=(v,n)=>{let s='';try{s=string(v==null?'':v)}catch{s=''}return from(s).slice(0,n).join('')};
 let failed=null, sent=false;
 const note=(problem,message,extra)=>{if(check&&!failed){failed=Object.assign({ok:false,problem:problem,message:clip(message,180)},extra||{})}};
 parent.postMessage('untl:ready','*',[channel.port2]);
 window.addEventListener('error',e=>{
 if(!e||e.target&&e.target!==window)return;
 const message=clip(e&&e.message,180), kind=e&&e.error&&e.error.name, line=e&&e.lineno||0;
 post({error:message,line:line,kind:kind});
 note('error',message,{kind:kind,line:line});
 });
 window.addEventListener('unhandledrejection',e=>{
 if(!check||sent)return;
 let reason; try{const r=e&&e.reason; if(r&&typeof r==='object'&&bridgeErrors.has(r))return; reason=r&&typeof r==='object'&&'message' in r?r.message:r}catch{}
 const message=clip(reason,180)||'A promise failed with no handler.';
 note('rejection',message,{});
 });
 if(check){
 let startedAt=0;
 const evaluate=()=>{
 if(failed) return failed;
 let text='', visible=false;
 try{text=document.body?(document.body.innerText||''):''}catch{}
 if(!text.trim()&&document.body){
 try{const els=document.body.querySelectorAll('img,svg,canvas,video,iframe,input,select,textarea,button,a,[role="button"]');
 for(let i=0;i<els.length;i++){if(els[i].getClientRects().length){visible=true;break}}}catch{}
 }
 if(!text.trim()&&!visible){
 if(startedAt&&Date.now()-startedAt<${CHECK_EMPTY_WAIT_MS}) return null;
 return {ok:false,problem:'empty',message:'The page shows nothing after loading.'};
 }
 const viewport=window.innerWidth||0;
 const wide=Math.max(document.documentElement?document.documentElement.scrollWidth||0:0,document.body?document.body.scrollWidth||0:0);
 if(viewport>0&&wide>viewport+1) return {ok:false,problem:'overflow',message:'The page is '+wide+' px wide at a '+viewport+' px phone width, so it scrolls sideways.',width:wide,viewport:viewport};
 return {ok:true};
 };
 const finish=()=>{
 if(sent)return;
 const result=evaluate();
 if(!result){later(finish,100);return}
 sent=true; post({check:result});
 };
 const startCheck=()=>{if(!startedAt)startedAt=Date.now();later(finish,${CHECK_SETTLE_MS})};
 if(document.readyState==='complete') startCheck(); else window.addEventListener('load',startCheck,{once:true});
 later(startCheck,${CHECK_MAX_MS});
 }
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
  check = false,
  onChecked,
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
      },
      check,
    ),
  );
  useEffect(() => {
    const frame = el.current!;
    let port: MessagePort | undefined;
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
    function start(e: MessageEvent) {
      if (
        port ||
        !isFrameReady(e, frame.contentWindow) ||
        !e.ports[0]
      )
        return;
      port = e.ports[0];
      port.onmessage = async ({ data: m }) => {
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
      port?.close();
    };
  }, [src, html, server]);
  return (
    <div className={"studio-frame" + (check ? " is-checking" : "")}>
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
