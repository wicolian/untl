#!/usr/bin/env node
"use strict";
// Local test runner for server-action apps in hosted evaluation mode.
// Started by scripts/eval-generator.mjs as a separate process so agent-browser
// commands cannot block its HTTP server. It serves the generated HTML inside a
// sandboxed iframe with the same window.untl bridge, and runs window.untl.run
// calls through the repository's local runtime sandbox (runtime/sandbox.js).
// It never calls run.untl.fyi or launches anything to AWS; state is saved to
// the normal local Untl server's guest share endpoint.

const { createServer } = require("node:http");
const path = require("node:path");

const runtimeDir = path.join(__dirname, "..", "runtime");
const sandbox = require(path.join(runtimeDir, "sandbox.js"));

function runnerDocument(app, state) {
  const payload = JSON.stringify(
    JSON.stringify({ data: app.data || {}, links: app.links || [], state: state || {}, server: true }),
  ).replaceAll("<", "\\u003c");
  const boot = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'">
<meta name="referrer" content="no-referrer"><script>
(()=>{
 const {data,links,state,server}=JSON.parse(${payload});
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
 if(!next||typeof next!=='object'||Array.isArray(next)||!bytes||bytes.length>256000)throw Error('Keep saved state under 256 KB.');
 send('save',bytes,{resolve,reject,next:JSON.parse(bytes)});
 });
 const run=input=>new Promise((resolve,reject)=>{
 let bytes;try{bytes=JSON.stringify(input)}catch{throw Error('untl.run takes plain JSON.')}
 if(!input||typeof input!=='object'||Array.isArray(input)||!bytes||bytes.length>32000)throw Error('untl.run takes a plain object under 32 KB.');
 send('run',bytes,{resolve,reject,run:true});
 });
 Object.defineProperty(window,'untl',{value:Object.freeze({data:freeze(data),links:freeze(links),get state(){return current},server,save,run})});
 parent.postMessage('untl:ready','*',[channel.port2]);
 window.addEventListener('error',e=>port.postMessage({error:String(e.message).slice(0,180),line:e.lineno,kind:e.error&&e.error.name}));
 })();
</script>`;
  const srcdoc = boot + String(app.html || "").replace(/^\s*<!doctype html>/i, "");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Untl runner</title>
<style>html,body{margin:0;padding:0;background:#f6f7f9}.studio-frame{margin:11px;border:1px solid #e3e6ec;border-radius:14px;overflow:hidden;background:#fff}.studio-frame iframe{display:block;width:100%;height:calc(100dvh - 80px);min-height:420px;border:none}.studio-warning{padding:10px 12px;font:14px/1.4 system-ui,sans-serif;color:#8a4b00;background:#fff6e5;border-bottom:1px solid #f0d9a8}</style></head>
<body><div class="studio-frame"><div class="studio-warning" role="alert" style="display:none"></div><iframe title="Generated app" sandbox="allow-scripts allow-forms"></iframe></div>
<script>
const SRCDOC = ${JSON.stringify(srcdoc).replaceAll("<", "\\u003c")};
const APP_ID = ${JSON.stringify(app.id)};
const iframe = document.querySelector("iframe");
const warnEl = document.querySelector(".studio-warning");
function warn(msg){ warnEl.textContent = msg; warnEl.style.display = msg ? "block" : "none"; }
let port = null, busy = false;
function start(e){
 if (port || e.source !== iframe.contentWindow || e.data !== "untl:ready" || !e.ports[0]) return;
 port = e.ports[0];
 port.onmessage = async ({data:m}) => {
  if (typeof m?.error === "string") {
   const kind = ["TypeError","ReferenceError","SyntaxError","RangeError"].includes(m.kind) ? m.kind : "Runtime error";
   warn("App error. " + kind + ": " + m.error);
   return;
  }
  if (!Number.isInteger(m?.id) || typeof m.bytes !== "string") return;
  const reply = (error, bytes) => port?.postMessage({id:m.id, error, bytes});
  if (busy) { reply(m.kind === "run" ? "Another action is running. Try again." : "Save in progress. Try again."); return; }
  busy = true;
  try {
   if (m.kind === "run") {
    const r = await fetch("/run/" + APP_ID, {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({input: JSON.parse(m.bytes)})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(j.error || "The app could not complete this action.");
    reply(undefined, JSON.stringify({state:j.state, output:j.output}));
   } else {
    const r = await fetch("/save/" + APP_ID, {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({state: JSON.parse(m.bytes)})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(j.error || "Could not save changes.");
    reply();
   }
   warn("");
  } catch (err) {
   const msg = (err && err.message) || String(err);
   reply(msg);
   warn(msg);
  } finally { busy = false; }
 };
}
window.addEventListener("message", start);
iframe.srcdoc = SRCDOC;
</script></body></html>`;
}

const apps = new Map();
let seq = 0;

async function api(base, route, options = {}) {
  const res = await fetch(base + route, {
    method: options.method || "GET",
    headers: { ...(options.body ? { "content-type": "application/json" } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || "HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  return { data, res };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 400_000) reject(new Error("Request too large."));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("Invalid JSON."));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/register" && req.method === "POST") {
      const app = await readBody(req);
      const id = "r" + ++seq + "_" + Math.random().toString(36).slice(2, 10);
      apps.set(id, app);
      return send(res, 200, { id });
    }
    const runner = pathname.match(/^\/runner\/([A-Za-z0-9_-]+)$/);
    const run = pathname.match(/^\/run\/([A-Za-z0-9_-]+)$/);
    const save = pathname.match(/^\/save\/([A-Za-z0-9_-]+)$/);
    const id = runner?.[1] || run?.[1] || save?.[1];
    const app = id && apps.get(id);
    if (!app) return send(res, 404, { error: "Not found." });
    if (runner && req.method === "GET") {
      const { data: current } = await api(app.base, `/api/share/${app.token}`);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(runnerDocument({ ...app, id }, current.state));
      return;
    }
    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
    const body = await readBody(req);
    const { data: current } = await api(app.base, `/api/share/${app.token}`);
    let nextState = body.state;
    if (run) {
      if (!body.input || typeof body.input !== "object" || Array.isArray(body.input)) {
        return send(res, 400, { error: "untl.run takes a plain object under 32 KB." });
      }
      let result;
      try {
        result = await sandbox.reduce(app.server, body.input, current.state || {}, app.data || {}, app.links || []);
      } catch {
        return send(res, 422, { error: "The app could not complete this action." });
      }
      if (
        !result ||
        typeof result !== "object" ||
        !Object.hasOwn(result, "state") ||
        !Object.hasOwn(result, "output") ||
        !result.state ||
        typeof result.state !== "object" ||
        Array.isArray(result.state)
      ) {
        return send(res, 422, { error: "The app could not complete this action." });
      }
      if (Buffer.byteLength(JSON.stringify(result.state)) > 64_000) {
        return send(res, 413, { error: "State exceeds 64 KB." });
      }
      nextState = result.state;
      try {
        const { data: saved } = await api(app.base, `/api/share/${app.token}`, {
          method: "POST",
          body: { version: current.version, state: nextState },
        });
        return send(res, 200, { state: nextState, output: result.output, version: saved.version });
      } catch (e) {
        return send(res, e.status || 400, { error: e.message || "Could not save changes." });
      }
    }
    if (save) {
      if (!nextState || typeof nextState !== "object" || Array.isArray(nextState)) {
        return send(res, 400, { error: "Store an object up to 256 KB." });
      }
      try {
        const { data: saved } = await api(app.base, `/api/share/${app.token}`, {
          method: "POST",
          body: { version: current.version, state: nextState },
        });
        return send(res, 200, { version: saved.version });
      } catch (e) {
        return send(res, e.status || 400, { error: e.message || "Could not save changes." });
      }
    }
    return send(res, 404, { error: "Not found." });
  } catch (e) {
    return send(res, 500, { error: e.message || "Runner error." });
  }
});

server.listen(0, "127.0.0.1", () => {
  process.stdout.write(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` }) + "\n");
});
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
