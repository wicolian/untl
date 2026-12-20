import type { TableSnapshot } from "./previewStore";
import { threePage } from "./threePage";
import {
  CHECK_EMPTY_WAIT_MS,
  CHECK_MAX_MS,
  CHECK_SETTLE_MS,
} from "./appcheck";
import { readTheme, themeCss } from "./appFile";
import type { SharedState, Snapshot } from "./v2types";

export const MAX_STATE = 256000;
export const MAX_INPUT = 32000;

// A draft's declared tables and server functions, run in memory inside the
// sandboxed frame so a starter's preview shows its sample rows before publish.
export type PreviewTables = {
  saved?: TableSnapshot;
  persist?: boolean;
  tables?: Record<string, unknown>;
  functions?: Record<string, { code?: string; ownerOnly?: boolean }>;
};

// Only pass an explicit data projection into the frame. No cookies, links, keys or host requests.
export function documentFor(
  html: string,
  initial: Snapshot & { state: SharedState; server: boolean; records?: boolean; tables?: boolean; assist?: boolean; listen?: boolean; grow?: boolean; user?: { id: string; email: string; name?: string; role?: string } | null; people?: { id: string; name: string; email: string; role: string }[] | null; previewTables?: PreviewTables | null; rowsScoped?: boolean; signInAt?: string },
  check: boolean,
) {
  const encoded = JSON.stringify(JSON.stringify({ ...initial, check })).replaceAll(
    "<",
    "\\u003c",
  );
  const theme = readTheme(html);
  const themeStyle = theme ? `<style>${themeCss(theme)}</style>` : "";
  const previewOn = !!initial.previewTables;
  // Vendor files (vetted packages and heavy kit libraries) are immutable scripts
  // served from the app's own origin under /vendor/. The frame is opaque-origin,
  // so that path is named explicitly: no other script path or origin is allowed.
  const vendorOrigin = typeof location !== "undefined" && /^https?:$/.test(location.protocol) ? location.origin + "/vendor/" : "";
  const boot = `<!doctype html><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'${previewOn ? " 'unsafe-eval'" : ""}${vendorOrigin ? " " + vendorOrigin : ""}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'">${themeStyle}
 <style>
 /* Older generated tables used pale warning fills even in dark mode. */
 :root[data-studio-dark] :is(tr,td):is([class~="bg-amber-50"],[class~="bg-yellow-50"],[class~="bg-orange-50"],[class~="bg-amber-100"]) {
   background-color:color-mix(in oklab,var(--warning) 15%,var(--background));
   color:var(--foreground);
 }
 </style>
 <meta name="referrer" content="no-referrer"><script>
 (()=>{
 const {data,links,state,server,check,records:recordsOn,tables:tablesOn,assist:assistOn,listen:listenOn,grow,user,people,previewTables:previewCfg,rowsScoped:scopedOn,signInAt}=JSON.parse(${encoded});
 const from=Array.from, string=String, later=setTimeout;
 function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v)}return v}
 let current=state;
 document.addEventListener("submit",event=>event.preventDefault(),true);
 const channel=new MessageChannel(), port=channel.port1, pending=new Map();
 const portPost=MessagePort.prototype.postMessage.bind(port);
 const post=m=>{try{portPost(m)}catch{}};
 // Embedded pages follow the content height. A layout such as min-height:100vh
 // with padding grows with its own frame, so stop when only the frame changed.
 let lastHeight=0,lastExtra=0,lastText=-1,repeats=0;
 const sendHeight=()=>{try{const root=document.documentElement,h=root?Math.ceil(root.scrollHeight):0; if(!h||h===lastHeight)return; const extra=h-window.innerHeight,text=document.body?document.body.textContent.length:0; repeats=extra>0&&extra===lastExtra&&text===lastText?repeats+1:0; if(repeats>1)return; lastExtra=extra; lastText=text; lastHeight=h; post({kind:'height',height:h})}catch{}};
 if(grow){window.addEventListener('resize',sendHeight);window.addEventListener('load',sendHeight);const heightLoop=()=>{sendHeight();later(heightLoop,800)};later(heightLoop,200)}
 const bridgeErrors=new WeakSet();
 const untlError=m=>{const e=new Error(m); try{bridgeErrors.add(e)}catch{} return e};
 let seq=0;
 const recListeners=[], recPending=new Map(); let recSeq=0, recConnections=freeze({}), recAll=freeze([]), recReports=freeze({}), recAi=freeze({used:0,limit:0,available:true}), recLoaded=false, recResolve;
 const recReady=new Promise(r=>{recResolve=r});
 const recNotify=()=>{const list=recAll; for(const fn of recListeners.slice()){try{fn(list)}catch(e){later(()=>{throw e},0)}}};
 const recCall=req=>new Promise((resolve,reject)=>{
  const id='rec'+(++recSeq); recPending.set(id,{resolve,reject});
  post(Object.assign({id:id,kind:'records'},req));
  later(()=>{if(recPending.delete(id))reject(untlError('The server did not answer. Try again.'))},300000);
 });
 const recUpdate=m=>{recAll=freeze(Array.isArray(m.records)?m.records:[]);recReports=freeze(m.reports&&typeof m.reports==='object'?m.reports:{});recAi=freeze({used:Number(m.ai&&m.ai.used)||0,limit:Number(m.ai&&m.ai.limit)||0,available:!(m.ai&&m.ai.available===false)});if(m.connections&&typeof m.connections==='object')recConnections=freeze(m.connections);recLoaded=true;recResolve(recAll);recNotify()};
 let recTouched=false;
 const touchRecords=()=>{if(recordsOn&&!recTouched){recTouched=true;post({kind:'records',op:'use'})}};
 const recordsApi=recordsOn?{get all(){touchRecords();return recAll},onChange(fn){if(typeof fn!=='function')throw untlError('onChange needs a function.');recListeners.push(fn);if(recLoaded)later(()=>{try{fn(recAll)}catch(e){later(()=>{throw e},0)}},0);return()=>{const i=recListeners.indexOf(fn);if(i>=0)recListeners.splice(i,1)}},ready:recReady,add(fields,options){if(!fields||typeof fields!=='object'||Array.isArray(fields))return Promise.reject(untlError('Add takes the record fields as a plain object.'));return recCall({op:'add',fields:fields,auto:!(options&&options.auto===false)})},update(id,fields){if(typeof id!=='string'||!id)return Promise.reject(untlError('Choose a record to update.'));if(!fields||typeof fields!=='object'||Array.isArray(fields))return Promise.reject(untlError('Update takes the changed fields as a plain object.'));return recCall({op:'update',rid:id,fields:fields})},run(step,id){if(typeof step!=='string'||!step)return Promise.reject(untlError('Name the step to run.'));if(typeof id!=='string'||!id)return Promise.reject(untlError('Choose a record to run this step on.'));return recCall({op:'run',step:step,rid:id})},report(step){if(typeof step!=='string'||!step)return Promise.reject(untlError('Name the step to run.'));return recCall({op:'report',step:step})},get reports(){return recReports},get ai(){return recAi}}:undefined;
 const askCall=question=>new Promise((resolve,reject)=>{
  if(typeof question!=='string'||!question.trim()){reject(untlError('Ask a question first.'));return}
  if(question.trim().length>500){reject(untlError('Keep the question under 500 characters.'));return}
  const id='ask'+(++recSeq); recPending.set(id,{resolve,reject});
  post({id:id,kind:'assist',question:question.trim()});
  later(()=>{if(recPending.delete(id))reject(untlError('The assistant did not answer. Try again.'))},32000);
 });
 const ask=question=>askCall(question).then(m=>freeze({answer:string(m&&m.answer||''),actions:Array.isArray(m&&m.actions)?m.actions:[]}));
 const listenCall=()=>new Promise((resolve,reject)=>{
  const id='listen'+(++recSeq); recPending.set(id,{resolve,reject});
  post({id:id,kind:'listen'});
  later(()=>{if(recPending.delete(id))reject(untlError('The voice recorder did not answer. Try again.'))},180000);
 });
 const listen=()=>listenCall().then(m=>freeze({text:string(m&&m.text||''),language:string(m&&m.language||'')}));
 // Compiled kit apps normally follow the device. Studio can change theme
 // independently, including while the app is still mounting.
 let studioDark;
 function applyStudioMode(){
   const root=document.documentElement;
   if(typeof studioDark!=='boolean'||!document.querySelector('meta[name="generator"][content="untl-sandbox-v1"]'))return;
   root.classList.toggle('dark',studioDark);
   root.toggleAttribute('data-studio-dark',studioDark);
 }
 // The compressed kit can finish loading after the frame's load event.
 window.addEventListener('load',()=>{
   applyStudioMode();
   const mount=document.getElementById('root');
   if(mount&&!mount.childNodes.length&&typeof MutationObserver!=='undefined'){
     const ready=new MutationObserver(()=>{ready.disconnect();applyStudioMode()});
     ready.observe(mount,{childList:true});
   }
 });
 window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change',()=>later(applyStudioMode,0));
 port.onmessage=({data:m})=>{
 if(m&&m.kind==='studio-mode'){studioDark=m.dark;applyStudioMode();return}
 if(m&&m.push==='records'){recUpdate(m);return}
 if(m&&m.kind==='records'){const req=recPending.get(m.id);if(!req)return;recPending.delete(m.id);if(typeof m.error==='string'){req.reject(untlError(m.error));return}req.resolve(freeze(m.report!==undefined?m.report:m.record));return}
 if(m&&m.kind==='table'){const req=recPending.get(m.id);if(!req)return;recPending.delete(m.id);if(typeof m.error==='string'){req.reject(untlError(m.error));return}req.resolve(freeze(Array.isArray(m.rows)?m.rows:[]));return}
 if(m&&(m.kind==='call'||m.kind==='preview-save')){const req=recPending.get(m.id);if(!req)return;recPending.delete(m.id);if(typeof m.error==='string'){req.reject(untlError(m.error));return}req.resolve(freeze(m.output===undefined?null:m.output));return}
 if(m&&m.kind==='assist'){const req=recPending.get(m.id);if(!req)return;recPending.delete(m.id);if(typeof m.error==='string'){req.reject(untlError(m.error));return}req.resolve(m);return}
 if(m&&m.kind==='listen'){const req=recPending.get(m.id);if(!req)return;recPending.delete(m.id);if(typeof m.error==='string'){req.reject(untlError(m.error));return}req.resolve(m);return}
 const req=pending.get(m&&m.id); if(!req)return;pending.delete(m.id);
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
 startupWrite();
 send('save',bytes,{resolve,reject,next:JSON.parse(bytes)});
 });
 const run=input=>new Promise((resolve,reject)=>{
 let bytes;try{bytes=JSON.stringify(input)}catch{throw untlError('untl.run takes plain JSON.')}
 if(!input||typeof input!=='object'||Array.isArray(input)||!bytes||new TextEncoder().encode(bytes).length>${MAX_INPUT})throw untlError('untl.run takes a plain object under 32 KB.');
 if(server)startupWrite();
 send('run',bytes,{resolve,reject,run:true});
 });
 const tableCall=(kind,payload)=>new Promise((resolve,reject)=>{
  const id='tb'+(++recSeq); recPending.set(id,{resolve,reject});
  post(Object.assign({id:id,kind:kind},payload));
  later(()=>{if(recPending.delete(id))reject(untlError('The server did not answer. Try again.'))},20000);
 });
 const previewOn=!!previewCfg;
 const pvClone=(v)=>{try{return v===undefined?undefined:JSON.parse(JSON.stringify(v))}catch{return v}};
 const pvStore=Object.assign(Object.create(null),previewCfg?.saved?.rows);
 let pvSeq=previewCfg?.saved?.seq??0;
 // The parent owns the key. Only the table snapshot crosses the private port.
 const pvSave=()=>previewCfg?.persist
   ? tableCall('preview-save',{bytes:JSON.stringify({rows:pvStore,seq:pvSeq})})
   : Promise.resolve();
 const pvTable=(name)=>{if(typeof name!=='string'||!name||!Object.prototype.hasOwnProperty.call((previewCfg&&previewCfg.tables)||{},name))throw untlError('Unknown table: '+string(name)); if(!pvStore[name])pvStore[name]=[]; return pvStore[name]};
 const pvDb={list(table,opts){const rows=pvTable(table);const limit=opts&&typeof opts.limit==='number'?opts.limit:rows.length;return rows.slice(0,limit).map(pvClone)},get(table,id){const rows=pvTable(table);const row=rows.find((r)=>r&&r.id===id);return row?pvClone(row):null},insert(table,row){if(!row||typeof row!=='object'||Array.isArray(row))throw untlError('Add takes a plain object.');const rows=pvTable(table);const made=Object.assign({},row,{id:'row_'+(++pvSeq)});rows.push(made);return pvClone(made)},update(table,id,patch){const rows=pvTable(table);const row=rows.find((r)=>r&&r.id===id);if(!row)throw untlError('Record not found.');Object.assign(row,patch||{});return pvClone(row)},delete(table,id){const rows=pvTable(table);const i=rows.findIndex((r)=>r&&r.id===id);if(i>=0)rows.splice(i,1);return {deleted:i>=0}}};
 const pvRun=(fn,input)=>{const fns=(previewCfg&&previewCfg.functions)||{};const spec=fns[fn];if(!spec||typeof spec.code!=='string')throw untlError('Unknown function: '+string(fn));let made;try{made=(new Function('return ('+spec.code+')'))()}catch(e){throw untlError('This server function could not run in preview.')}if(typeof made!=='function')throw untlError('This server function could not run in preview.');const pvCtx=freeze({user:freeze({email:user&&typeof user==='object'&&typeof user.email==='string'?user.email:null,role:user&&typeof user==='object'&&typeof user.role==='string'?user.role:'owner'}),app:freeze({id:null}),action:typeof fn==='string'?fn:null,reason:null});return made(input||{},pvDb,pvCtx)};
 // A starter opens with its sample rows loaded, in this frame only.
 if(previewOn&&!previewCfg.saved&&previewCfg.functions?.load_sample){try{pvRun('load_sample',{});void pvSave().catch(()=>{})}catch{}}
 const previewTablesApi=previewOn?{read(name){try{return Promise.resolve(pvTable(name).map(pvClone))}catch(e){return Promise.reject(e)}},call(fn,input){try{if(typeof fn!=='string'||!fn)throw untlError('Name the server function to call.');if(!input||typeof input!=='object'||Array.isArray(input))throw untlError('Function input must be a plain object.');const out=pvClone(pvRun(fn,input));return pvSave().then(()=>out===undefined?null:out)}catch(e){return Promise.reject(e instanceof Error&&e.message?e:untlError('The function failed.'))}}}:undefined;
 const tablesApi=tablesOn?{read(name){if(typeof name!=='string'||!name)return Promise.reject(untlError('Name the table to read.'));return tableCall('table',{op:'read',table:name})},call(fn,input,opts){if(typeof fn!=='string'||!fn)return Promise.reject(untlError('Name the server function to call.'));if(!input||typeof input!=='object'||Array.isArray(input))return Promise.reject(untlError('Function input must be a plain object.'));let bytes;try{bytes=JSON.stringify(input)}catch{return Promise.reject(untlError('Function input must be plain JSON.'))}if(!bytes||new TextEncoder().encode(bytes).length>32000)return Promise.reject(untlError('Keep function input under 32 KB.'));const extra={};if(opts&&typeof opts==='object'){if(typeof opts.reason==='string')extra.reason=opts.reason.slice(0,500);if(opts.confirmed===true)extra.confirmed=true}return tableCall('call',Object.assign({op:'call',fn:fn,input:bytes},extra))}}:undefined;
 const tablesObject=previewTablesApi?Object.freeze(previewTablesApi):tablesApi?Object.freeze(tablesApi):undefined;
 const recordsObject=recordsApi?Object.freeze(recordsApi):undefined;
 const bridgeObj={data:freeze(data),links:freeze(links),get state(){return current},server,save,run};
 if(user&&typeof user==='object')bridgeObj.user=freeze({id:String(user.id),email:String(user.email),...(typeof user.name==='string'?{name:user.name}:{}),...(typeof user.role==='string'?{role:user.role}:{})});
 if(Array.isArray(people))bridgeObj.people=freeze(people.map(p=>({id:String(p&&p.id||''),name:String(p&&p.name||''),email:String(p&&p.email||''),role:String(p&&p.role||'')})));
 if(scopedOn===true)bridgeObj.rowsScoped=true;
 if(typeof signInAt==='string'&&signInAt)bridgeObj.signInAt=string(signInAt);
 if(recordsApi)Object.defineProperty(bridgeObj,'records',{enumerable:true,get(){touchRecords();return recordsObject}});
 if(tablesApi||previewTablesApi)Object.defineProperty(bridgeObj,'tables',{enumerable:true,get(){return tablesObject}});
 if(recordsOn){
  bridgeObj.act=function(action,id){if(typeof action!=='string'||!action)return Promise.reject(untlError('Name the action to run.'));if(typeof id!=='string'||!id)return Promise.reject(untlError('Choose a record for this action.'));touchRecords();return recCall({op:'act',action:action,rid:id})};
  Object.defineProperty(bridgeObj,'connections',{enumerable:true,get(){touchRecords();return recConnections}});
  bridgeObj.connect=function(name){if(typeof name!=='string'||!name)return;post({kind:'records',op:'connect',name:name})};
 }
 if(assistOn)bridgeObj.ask=ask;
 if(listenOn)bridgeObj.listen=listen;
 Object.defineProperty(window,'untl',{value:Object.freeze(bridgeObj)});
 const clip=(v,n)=>{let s='';try{s=string(v==null?'':v)}catch{s=''}return from(s).slice(0,n).join('')};
 let failed=null, sent=false, interacted=false;
 const started=Date.now();
 const startupWrite=()=>{
 if(!check||interacted||failed)return;
 if(!sent)note('startupSave','');
 else if(Date.now()-started<${CHECK_MAX_MS}){
 // A delayed startup write after first paint can still offer a manual fix.
 note('startupSave','');
 post({error:'Opening this app can change saved results. Only save after a user action.',line:0});
 }
 };
 const note=(problem,message,extra)=>{if(check&&!failed){failed=Object.assign({ok:false,problem:problem,message:clip(message,180)},extra||{})}};
 parent.postMessage('untl:ready','*',[channel.port2]);
 let typingTimer=0;
 const markTyping=()=>{parent.postMessage({untlTyping:true},'*');clearTimeout(typingTimer);typingTimer=later(()=>{parent.postMessage({untlTyping:false},'*')},3000);};
 window.addEventListener('keydown',markTyping,true);
 window.addEventListener('input',markTyping,true);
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
 post({error:message,line:0,kind:'Unhandled rejection',rejection:true});
 note('rejection',message,{});
 });
 if(check){
 // Catch renderer errors that libraries report without throwing.
 const logError=console.error.bind(console);
 console.error=(...args)=>{logError(...args);if(!sent)note('error','The app logged an error while starting.')};
 window.addEventListener('error',e=>{
 if(e.target&&e.target.tagName==='SCRIPT')note('error','A required script did not load. Use the built-in three.js engine for 3D.');
 },true);
 // A keyboard user can reach a preview before the first paint check finishes.
 const mark=e=>{if(e.isTrusted)interacted=true};
 for(const event of ['keydown','pointerdown','click','input'])window.addEventListener(event,mark,true);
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
  return boot + threePage(html.replace(/^\s*<!doctype html>/i, ""));
}
