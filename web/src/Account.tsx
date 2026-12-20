import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Moon, Sun } from "lucide-react";
import { api } from "./api";
import type { State } from "./types";
import { track } from "./analytics";
import { jobs, rememberJob, type JobKey } from "./jobs";
import { CATALOGUE, SUGGESTED, jobLabel } from "./connectData";
import { optional } from "./optional";
import type { Dataset, Edge } from "./v2types";
import { NamingDialog } from "./Connections";
import "./jobstep.css";
import SsoSignIn from "./SsoSignIn";

export const isDemo = location.hostname === "demo.untl.fyi";

export function Brand() {
  return (
    <span className="brand">
      <img width="26" height="26" alt="" src="/mark.svg" />
      Untl
    </span>
  );
}
export function Theme({ className = "u-icon" }: { className?: string }) {
  const [dark, set] = useState(
    document.documentElement.dataset.mode === "dark",
  );
  useEffect(() => {
    const observer = new MutationObserver(() => set(document.documentElement.dataset.mode === "dark"));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
    return () => observer.disconnect();
  }, []);
  return (
    <button
      type="button"
      className={className}
      aria-label={dark ? "Use light theme" : "Use dark theme"}
      onClick={() => {
        const mode = dark ? "light" : "dark";
        document.documentElement.dataset.mode = mode;
        localStorage.setItem("untl-theme", mode);
        set(!dark);
      }}
    >
      {dark ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}

// The same strands converge at the deadline and expand into the next application.
export function Loom() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current!,
      ctx = el.getContext("2d")!;
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    let id = 0,
      last = -1000;
    function frame(t: number) {
      if (!media.matches) id = requestAnimationFrame(frame);
      if (t - last < 48) return;
      last = t;
      const scale = el.width / 640;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, 640, 640);
      const phase = t * 0.00014;
      for (let i = 0; i < 144; i++) {
        const a = (i * Math.PI) / 72 + phase;
        ctx.beginPath();
        for (let j = 0; j <= 84; j++) {
          const v = j / 42 - 1;
          const radius = 192 * (0.075 + Math.abs(v) ** 1.14);
          const theta = a + v * 1.45;
          const x =
            320 + radius * Math.cos(theta) + 14 * Math.sin(4 * v + phase);
          const y =
            320 +
            v * 213 +
            radius * 0.244 * Math.sin(theta) +
            9 * Math.sin(3 * theta) * v * v;
          if (j === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle =
          "rgba(238,250,255," + (0.27 + 0.31 * (1 + Math.cos(a))) + ")";
        ctx.lineWidth = i % 6 === 0 ? 1.6 : 0.75;
        ctx.stroke();
      }
      for (let i = 0; i < 620; i++) {
        const v = ((i * 0.618 + t * 0.00009) % 1) * 2 - 1;
        const r = (12 + 221 * Math.abs(v)) * (0.3 + (i % 23) / 25);
        const x =
          320 +
          r * Math.sin(i * 12.13 + phase + v) +
          14 * Math.sin(4 * v + phase);
        ctx.fillStyle = i % 4 ? "#ffffff92" : "#ffffff";
        ctx.fillRect(
          x,
          320 + v * 240 + Math.sin(i * 3.4) * 13,
          i % 7 === 0 ? 2.4 : 1.4,
          1.6,
        );
      }
    }
    frame(0);
    return () => cancelAnimationFrame(id);
  }, []);
  return <canvas aria-hidden="true" ref={ref} width="1280" height="1280" />;
}
export function Account({ onReady }: { onReady: (s: State) => void }) {
  const [signing, set] = useState(
    !isDemo && localStorage.getItem("untl-returning") === "yes",
  );
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  // A new workspace answers one question before Home: the job it came for,
  // then connects a source or loads sample data before it opens.
  const [fresh, setFresh] = useState<State | null>(null);
  const [connectJob, setConnectJob] = useState<JobKey | null>(null);
  const [tryText, setTryText] = useState("");
  const [tryError, setTryError] = useState("");
  async function startTry() {
    const text = tryText.trim();
    if (!text || busy) return;
    working(true);
    setTryError("");
    fail("");
    try {
      const s = await api<State>("/api/try", { prompt: text });
      try {
        sessionStorage.setItem("untl-try-prompt", text);
      } catch {
        /* private mode: the workspace still opens, the prompt box is empty */
      }
      track("try_started");
      onReady(s);
    } catch (e) {
      setTryError((e as Error).message || "Could not start the preview. Try again.");
      working(false);
    }
  }
  return (
    <main className="account">
      <section className="access">
        <header>
          <Brand />
          <Theme />
        </header>
        {fresh && connectJob ? (
          <ConnectStep
            job={connectJob}
            onDone={(path) => {
              if (path) location.hash = path;
              onReady(fresh);
            }}
          />
        ) : fresh ? (
          <JobStep
            onDone={(job) => {
              if (job) {
                rememberJob(job);
                track("workspace_job", { job });
                void optional("/api/workspace/job", { job });
                setConnectJob(job);
              } else onReady(fresh);
            }}
          />
        ) : (
        <form
          aria-busy={busy}
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            working(true);
            fail("");
            const fields = isDemo
              ? {}
              : Object.fromEntries(new FormData(e.currentTarget));
            try {
              const s = await api<State>(
                isDemo ? "/api/demo" : signing ? "/api/login" : "/api/signup",
                fields,
              );
              if (!isDemo) localStorage.setItem("untl-returning", "yes");
              else track("demo_started");
              // The demo opens on the POC story: two live apps and a closed one.
              // A server without the route still opens the plain demo.
              if (isDemo)
                await optional("/api/demo/story", {
                  tzOffset: new Date().getTimezoneOffset(),
                });
              if (!isDemo && !signing) {
                working(false);
                setFresh(s);
              } else onReady(s);
            } catch (e) {
              fail((e as Error).message);
              working(false);
            }
          }}
        >
          {isDemo ? (
            <>
              <h1>Try Untl for 24 hours</h1>
              <p>
                Your business map is permanent. The apps on it are temporary.
                This demo shows a sales team: three proofs of concept on
                prospect data. Each prospect sees only their rows, and each app
                ends when its deal closes.
              </p>
              <p>Fireworks Nexus Auto builds the app, with no key needed.</p>
              <div className="demo-note">
                Keep this browser signed in to return. Export your results
                before the demo ends.
              </div>
            </>
          ) : (
            <>
              {!signing && (
                <div className="try-box">
                  <h1>What do you want to build?</h1>
                  <p>
                    Describe an app and see it built before you sign up. Create
                    a free account to keep it and publish it.
                  </p>
                  <textarea
                    className="try-input"
                    aria-label="Describe the app you want to build"
                    placeholder="An approval tracker for our sales team, with a chart of open requests…"
                    maxLength={4000}
                    rows={3}
                    value={tryText}
                    onChange={(e) => {
                      setTryText(e.target.value);
                      setTryError("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        void startTry();
                      }
                    }}
                  />
                  {tryError && <p role="alert">{tryError}</p>}
                  <button
                    type="button"
                    className="u-primary"
                    disabled={busy || !tryText.trim()}
                    onClick={() => void startTry()}
                  >
                    <span aria-live="polite">
                      {busy ? "Starting a preview…" : "Build it free"}
                    </span>
                    <ArrowRight size={17} aria-hidden />
                  </button>
                  <p className="try-fine">
                    No account needed. A preview workspace lasts 24 hours.
                  </p>
                  <div className="try-or" aria-hidden="true">
                    <span>or create your workspace</span>
                  </div>
                </div>
              )}
              <h1>{signing ? "Welcome back" : "Create your workspace"}</h1>
              <p>
                {signing
                  ? "Sign in to manage your apps and results."
                  : "Build an app for your team. Choose when it closes and keep the results."}
              </p>
              {!signing && (
                <label>
                  Your name
                  <input
                    name="name"
                    required
                    maxLength={64}
                    autoComplete="name"
                  />
                </label>
              )}
              <label>
                Email
                <input
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete={signing ? "username" : "email"}
                  placeholder="you@company.com"
                />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete={signing ? "current-password" : "new-password"}
                  placeholder={
                    signing ? "Enter your password" : "At least 8 characters"
                  }
                />
              </label>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            className={isDemo || signing ? "u-primary" : "studio-tool"}
            disabled={busy}
          >
            <span aria-live="polite">
              {busy
                ? isDemo
                  ? "Setting up your demo: 3 apps…"
                  : "Opening workspace…"
                : isDemo
                  ? "Start a demo workspace"
                  : signing
                    ? "Sign in"
                    : "Create workspace"}
            </span>
            <ArrowRight size={17} aria-hidden />
          </button>
          {isDemo ? (
            <div className="switch">
              Want your own workspace?{" "}
              <a className="u-link" href="https://app.untl.fyi/">
                Create an account
              </a>
            </div>
          ) : (
            <div className="switch">
              {signing ? "New to Untl?" : "Already have an account?"}{" "}
              <button
                type="button"
                className="u-link"
                disabled={busy}
                onClick={() => {
                  set(!signing);
                  fail("");
                }}
              >
                {signing ? "Create a workspace" : "Sign in"}
              </button>
            </div>
          )}
          {signing && !isDemo && <SsoSignIn />}
        </form>
        )}
        <footer>
          {location.hostname === "app.untl.fyi" ? (
            <a href="https://demo.untl.fyi/">
              Try the demo <ArrowUpRight size={13} />
            </a>
          ) : (
            <span>{isDemo ? "Demo workspace" : "Private workspace"}</span>
          )}
          <a href="https://untl.fyi/" rel="noreferrer" target="_blank">
            About Untl <ArrowUpRight size={13} />
          </a>
        </footer>
      </section>
      <aside className="art">
        <div className="registration">
          <span>UNTL</span>
          <span>{isDemo ? "24-HOUR DEMO" : "STUDIO"}</span>
        </div>
        <Loom />
        <section>
          <h2>
            {isDemo ? "One day." : "Temporary apps."}
            <br />
            {isDemo ? "One live POC." : "Lasting results."}
          </h2>
          <p>
            {isDemo
              ? "Try an idea with your team."
              : "Set a deadline. Share a link. Keep the work."}
          </p>
        </section>
      </aside>
    </main>
  );
}

// Sign-up, second step: "What will you build first?". It sets the template
// chips on Home and the sources suggested first. One click, then Connect.
function JobStep({ onDone }: { onDone: (job: JobKey | null) => void }) {
  const [picked, pick] = useState<JobKey | null>(null);
  return (
    <form
      className="job-step"
      onSubmit={(e) => {
        e.preventDefault();
        onDone(picked);
      }}
    >
      <h1>What will you build first?</h1>
      <p>Next, connect a source for this job. You can also skip and add data later.</p>
      <div className="job-options" role="radiogroup" aria-label="First job">
        {jobs.map((j) => (
          <label key={j.key} className={"job-option" + (picked === j.key ? " is-on" : "")}>
            <input
              type="radio"
              name="job"
              value={j.key}
              checked={picked === j.key}
              onChange={() => pick(j.key)}
            />
            <span>
              <strong>{j.label}</strong>
              <small>{j.detail}</small>
            </span>
          </label>
        ))}
      </div>
      <button className="u-primary" disabled={!picked}>
        <span>Open my workspace</span>
        <ArrowRight size={17} aria-hidden />
      </button>
      <div className="switch">
        <button type="button" className="u-link" onClick={() => onDone(null)}>
          Skip for now
        </button>
      </div>
    </form>
  );
}

// Sign-up, third step: connect a source for the picked job, or load the
// sample SaaS dataset. Skipping opens Home with nothing connected.
function ConnectStep({
  job,
  onDone,
}: {
  job: JobKey;
  onDone: (path?: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [mapReady, setMapReady] = useState<{
    datasets: Dataset[];
    edges: Edge[];
  } | null>(null);
  const suggested = SUGGESTED[job]
    .map((id) => CATALOGUE.find((c) => c.id === id))
    .filter((c): c is (typeof CATALOGUE)[number] => !!c);
  async function sample() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const out = await api<{ datasets: Dataset[]; edges: Edge[] }>(
        "/api/sources/sample",
        {},
      );
      setMapReady(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the sample data.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="job-step connect-step"
      onSubmit={(e) => {
        e.preventDefault();
        onDone();
      }}
    >
      <h1>Connect your data</h1>
      <p>
        {loaded
          ? "Sample SaaS dataset loaded: Account, Contact, Deal, Ticket and Product usage, linked."
          : `Sources that fit ${/^[AEIOU]/i.test(jobLabel(job)) ? "an" : "a"} ${jobLabel(job)}. Connect one now, or load a sample dataset to try it first.`}
      </p>
      <div className="connect-list">
        {suggested.map((entry) => (
          <div className="connect-row" key={entry.id}>
            <span>
              <strong>{entry.title}</strong>
              <small>{entry.line}</small>
            </span>
            <button
              type="button"
              className="u-link"
              aria-label={`Connect ${entry.title}`}
              disabled={busy}
              onClick={() => onDone("settings/data")}
            >
              Connect
            </button>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="connect-error">
          {error}
        </p>
      )}
      {loaded ? (
        <button className="u-primary" type="submit">
          <span>Open my workspace</span>
          <ArrowRight size={17} aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          className="u-primary"
          disabled={busy}
          onClick={() => void sample()}
        >
          <span>{busy ? "Loading sample…" : "Use a sample SaaS dataset"}</span>
          <ArrowRight size={17} aria-hidden />
        </button>
      )}
      <div className="switch">
        {loaded ? (
          <button type="button" className="u-link" onClick={() => onDone("settings/data")}>
            Open Connections
          </button>
        ) : (
          <button type="button" className="u-link" onClick={() => onDone()}>
            Skip for now
          </button>
        )}
      </div>
      {mapReady && (
        <NamingDialog
          datasets={mapReady.datasets}
          edges={mapReady.edges}
          busy={false}
          error=""
          onConfirm={() => {
            setMapReady(null);
            setLoaded(true);
          }}
          onClose={() => {
            setMapReady(null);
            setLoaded(true);
          }}
        />
      )}
    </form>
  );
}
