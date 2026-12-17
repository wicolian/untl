import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import type { AppSummary } from "./v2types";
import "./evidence.css";

type Scan = {
  id: string; source: string; observed: string; observedAt: number; uncertainty: number;
  consent: boolean; synthetic: boolean; status: string; signature: string;
  createdAt: number; reviewNote: string | null;
};
type Entry = { id: number; at: number; kind: string; actor: string; body: Record<string, unknown> };
type Commitment = {
  id: string; buyer: string; performer: string; scope: string; priceCents: number; priceLabel: string;
  dueAt: number; proof: string; disputeRule: string; status: string; revision: number;
  buyerAcceptedAt: number | null; performerAcceptedAt: number | null; entries: Entry[];
};
type Settlement = {
  id: string; commitmentId: string; outcome: string; priceLabel: string;
  chargeLabel: string; withheldLabel: string; simulated: boolean; createdAt: number;
};
type Draft = { buyer: string; performer: string; scope: string; price: string; dueAt: string; proof: string; rule: string; note: string };

const SOURCES: Record<string, string> = { delivery_scan: "Delivery scan", shelf_evidence: "Shelf evidence", provider_refund: "Provider refund" };
const OUTCOMES: Record<string, string> = { delivered: "Delivered", partial: "Partial delivery", missed: "Missed", cancelled: "Cancelled" };
const STATUS: Record<string, string> = {
  verified: "Verified", manual_review: "Manual review", rejected: "Rejected", pending: "Waiting for both sides",
  active: "Active", success: "Success", partial: "Partial delivery", late: "Late work", missed: "Missed work", cancelled: "Cancelled",
};
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const localInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const toMs = (value: string) => (value ? new Date(value).getTime() : 0);
const cents = (value: string) => Math.round(Number(value) * 100);

function TermsFields({ value, change, note }: { value: Draft; change: (next: Draft) => void; note?: boolean }) {
  const input = (key: keyof Draft, label: string, extra: Record<string, unknown> = {}) => (
    <label>{label}
      <input value={value[key]} onChange={(e) => change({ ...value, [key]: e.target.value })} required {...extra} />
    </label>
  );
  return (
    <>
      {input("buyer", "Buyer")}
      {input("performer", "Performer")}
      {input("scope", "Agreed scope")}
      {input("price", "Price in USD (simulated)", { type: "number", min: "0.01", step: "0.01" })}
      {input("dueAt", "Due time", { type: "datetime-local" })}
      {input("proof", "Proof required")}
      {input("rule", "Dispute rule")}
      {note && input("note", "Correction note")}
    </>
  );
}

export default function Evidence({ apps }: { apps: AppSummary[] }) {
  const [appId, setAppId] = useState(apps[0]?.id || "");
  const [scans, setScans] = useState<Scan[]>([]);
  const [commitments, setCommitments] = useState<Commitment[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState("delivery_scan");
  const [observed, setObserved] = useState("delivered");
  const [observedAt, setObservedAt] = useState("");
  const [uncertainty, setUncertainty] = useState("10");
  const [consent, setConsent] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [creating, setCreating] = useState<Draft>({ buyer: "", performer: "", scope: "", price: "", dueAt: localInput(Date.now() + 86400000), proof: "", rule: "", note: "" });
  const [correcting, setCorrecting] = useState<Record<string, boolean>>({});
  const [pick, setPick] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!appId) return;
    try {
      const reply = await api<{ scans: Scan[]; commitments: Commitment[]; settlements: Settlement[] }>(`/api/evidence?app=${encodeURIComponent(appId)}`);
      setScans(reply.scans); setCommitments(reply.commitments); setSettlements(reply.settlements);
    } catch (e) { setError((e as Error).message); }
  }, [appId]);
  useEffect(() => { void load(); }, [load]);

  const verified = useMemo(() => scans.filter((s) => s.status === "verified"), [scans]);
  const settledBy = useMemo(() => new Map(settlements.map((s) => [s.commitmentId, s])), [settlements]);
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (!apps.length)
    return <section className="evidence"><h1>Evidence</h1><p>Create an app first. Evidence, commitments and sample charges belong to one app.</p></section>;

  return (
    <section className="evidence">
      <div className="u-row">
        <h1>Evidence</h1>
        <label className="evidence-pick">App{" "}
          <select value={appId} onChange={(e) => setAppId(e.target.value)}>
            {apps.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
          </select>
        </label>
      </div>
      <p className="evidence-note">Synthetic evidence and simulated funds only. No real scan, document or payment is uploaded or moved.</p>
      {error && <div role="alert" className="error">{error}</div>}

      <div className="evidence-card">
        <h2>1. Signed delivery scan</h2>
        <p className="evidence-note">A signed test payload with source, time, consent and uncertainty. A different result or uncertainty of 60 or more goes to manual review.</p>
        <form className="evidence-grid" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api("/api/evidence", { app: appId, source, observed, observedAt: observedAt ? toMs(observedAt) : undefined, uncertainty: Number(uncertainty), consent });
            setConsent(false); setObservedAt("");
          });
        }}>
          <label>Source<select value={source} onChange={(e) => setSource(e.target.value)}>{Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Result<select value={observed} onChange={(e) => setObserved(e.target.value)}>{Object.entries(OUTCOMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Observed time (blank for now)<input type="datetime-local" value={observedAt} onChange={(e) => setObservedAt(e.target.value)} /></label>
          <label>Uncertainty (0 to 100)<input type="number" min="0" max="100" value={uncertainty} onChange={(e) => setUncertainty(e.target.value)} required /></label>
          <label className="evidence-check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />Consent to use this synthetic evidence</label>
          <button className="u-primary" disabled={busy}>Save synthetic scan</button>
        </form>
        <ul className="evidence-list">
          {scans.map((s) => (
            <li key={s.id}>
              <strong>{SOURCES[s.source] || s.source}: {OUTCOMES[s.observed] || s.observed}</strong>
              <small>Synthetic · {STATUS[s.status] || s.status} · {when(s.observedAt)} · consent {s.consent ? "yes" : "no"} · uncertainty {s.uncertainty}% · signature {s.signature.slice(0, 12)}</small>
              {s.status === "manual_review" && (
                <div className="evidence-row">
                  <input aria-label="Review note" placeholder="Review note" value={notes[s.id] || ""} onChange={(e) => setNotes({ ...notes, [s.id]: e.target.value })} />
                  {[true, false].map((accept) => (
                    <button key={String(accept)} disabled={busy} onClick={() => void run(() => api(`/api/evidence/${s.id}/review`, { accept, note: notes[s.id] || "" }))}>
                      {accept ? "Accept after review" : "Reject"}
                    </button>
                  ))}
                </div>
              )}
              {s.reviewNote && <small>Review: {s.reviewNote}</small>}
            </li>
          ))}
          {!scans.length && <li><small>No scans for this app yet.</small></li>}
        </ul>
      </div>

      <div className="evidence-card">
        <h2>2. Commitment, evidence and settlement record</h2>
        <p className="evidence-note">Both sides accept the terms. History only grows; a correction is a new entry and asks both sides to accept again.</p>
        <form className="evidence-grid" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api("/api/commitments", { app: appId, buyer: creating.buyer, performer: creating.performer, scope: creating.scope, priceCents: cents(creating.price), dueAt: toMs(creating.dueAt), proof: creating.proof, disputeRule: creating.rule });
            setCreating({ ...creating, buyer: "", performer: "", scope: "", price: "", proof: "", rule: "" });
          });
        }}>
          <TermsFields value={creating} change={setCreating} />
          <button className="u-primary" disabled={busy}>Record commitment</button>
        </form>
        <ul className="evidence-list">
          {commitments.map((c) => {
            const settled = settledBy.get(c.id);
            const draft = drafts[c.id];
            return (
              <li key={c.id}>
                <strong>{c.buyer} buys from {c.performer}: {c.scope}</strong>
                <small>{c.priceLabel} · due {when(c.dueAt)} · revision {c.revision} · {STATUS[c.status] || c.status}</small>
                <small>Proof: {c.proof} · Dispute rule: {c.disputeRule}</small>
                <div className="evidence-row">
                  {(["buyer", "performer"] as const).map((side) => {
                    const at = side === "buyer" ? c.buyerAcceptedAt : c.performerAcceptedAt;
                    return (
                      <button key={side} disabled={busy || at !== null} onClick={() => void run(() => api(`/api/commitments/${c.id}/accept`, { side }))}>
                        {at ? `${side === "buyer" ? "Buyer" : "Performer"} accepted ${when(at)}` : `${side === "buyer" ? "Buyer" : "Performer"} accepts`}
                      </button>
                    );
                  })}
                  {!settled && (
                    <button className="u-link" onClick={() => {
                      const next = !correcting[c.id];
                      setCorrecting({ ...correcting, [c.id]: next });
                      if (next && !draft)
                        setDrafts({ ...drafts, [c.id]: { buyer: c.buyer, performer: c.performer, scope: c.scope, price: (c.priceCents / 100).toFixed(2), dueAt: localInput(c.dueAt), proof: c.proof, rule: c.disputeRule, note: "" } });
                    }}>{correcting[c.id] ? "Close correction" : "Add correction"}</button>
                  )}
                </div>
                {correcting[c.id] && !settled && draft && (
                  <form className="evidence-grid" onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await api(`/api/commitments/${c.id}/correct`, { note: draft.note, app: appId, buyer: draft.buyer, performer: draft.performer, scope: draft.scope, priceCents: cents(draft.price), dueAt: toMs(draft.dueAt), proof: draft.proof, disputeRule: draft.rule });
                      setCorrecting({ ...correcting, [c.id]: false });
                    });
                  }}>
                    <TermsFields value={draft} change={(next) => setDrafts({ ...drafts, [c.id]: next })} note />
                    <button disabled={busy}>Save correction as new entry</button>
                  </form>
                )}
                {!settled && c.status === "active" && (
                  <div className="evidence-row">
                    <select aria-label="Evidence scan for settlement" value={pick[c.id] ?? (verified[0]?.id || "")} onChange={(e) => setPick({ ...pick, [c.id]: e.target.value })}>
                      <option value="">No verified evidence (missed work)</option>
                      {verified.map((s) => <option key={s.id} value={s.id}>{SOURCES[s.source]} · {OUTCOMES[s.observed]} · {when(s.observedAt)}</option>)}
                    </select>
                    <button disabled={busy} onClick={() => void run(() => api(`/api/commitments/${c.id}/settle`, { scanId: pick[c.id] ?? (verified[0]?.id || null) }))}>Calculate sample charge</button>
                  </div>
                )}
                {settled && <p className="evidence-amount">{STATUS[settled.outcome] || settled.outcome}: charged {settled.chargeLabel}, withheld {settled.withheldLabel} of {settled.priceLabel}. Simulated funds only.</p>}
                <details>
                  <summary>History ({c.entries.length} entries, append only)</summary>
                  <ol>
                    {c.entries.map((entry) => (
                      <li key={entry.id}><small>{when(entry.at)} · {entry.kind} · {entry.actor}{typeof entry.body.note === "string" ? ` · ${entry.body.note}` : ""}{typeof entry.body.outcome === "string" ? ` · ${entry.body.outcome}` : ""}</small></li>
                    ))}
                  </ol>
                </details>
              </li>
            );
          })}
          {!commitments.length && <li><small>No commitments for this app yet.</small></li>}
        </ul>
      </div>

      <div className="evidence-card">
        <h2>3. Sample charge with simulated funds</h2>
        <p className="evidence-note">Success charges 100%, partial delivery 50%, late work 90%, cancellation and missed work 0%. Every amount is Simulated.</p>
        <ul className="evidence-list">
          {settlements.map((s) => (
            <li key={s.id}>
              <strong>{STATUS[s.outcome] || s.outcome}: {s.chargeLabel}</strong>
              <small>Price {s.priceLabel} · withheld {s.withheldLabel} · {when(s.createdAt)} · Simulated funds only, no payment provider</small>
            </li>
          ))}
          {!settlements.length && <li><small>No sample charges for this app yet.</small></li>}
        </ul>
      </div>
    </section>
  );
}
