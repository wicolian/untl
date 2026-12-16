import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Moon, Sun } from "lucide-react";
import { api } from "./api";
import type { State } from "./types";

export function Brand() {
  return (
    <span className="brand">
      <img width="26" height="26" alt="" src="/mark.svg" />
      Untl
    </span>
  );
}
export function Theme() {
  const [dark, set] = useState(
    document.documentElement.dataset.mode === "dark",
  );
  return (
    <button
      type="button"
      className="u-icon"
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
    localStorage.getItem("untl-returning") === "yes",
  );
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  return (
    <main className="account">
      <section className="access">
        <header>
          <Brand />
          <Theme />
        </header>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            working(true);
            fail("");
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            try {
              const s = await api<State>(
                signing ? "/api/login" : "/api/signup",
                fields,
              );
              localStorage.setItem("untl-returning", "yes");
              onReady(s);
            } catch (e) {
              fail((e as Error).message);
              working(false);
            }
          }}
        >
          <h1>{signing ? "Welcome back" : "Create your workspace"}</h1>
          <p>
            {signing
              ? "Sign in to manage your apps and results."
              : "Turn a list and a request into an app for your team."}
          </p>
          {!signing && (
            <label>
              Your name
              <input
                name="name"
                required
                maxLength={64}
                autoComplete="name"
                placeholder="Mira Shah"
              />
            </label>
          )}
          <label>
            Email
            <input
              name="email"
              type="email"
              required
              autoComplete="email"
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
          {error && <p role="alert">{error}</p>}
          <button className="u-primary" disabled={busy}>
            {busy
              ? "Opening workspace…"
              : signing
                ? "Sign in"
                : "Create workspace"}
            <ArrowRight size={17} />
          </button>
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
        </form>
        <footer>
          <span>Private workspace</span>
          <a href="https://untl.fyi/" rel="noreferrer" target="_blank">
            About Untl <ArrowUpRight size={13} />
          </a>
        </footer>
      </section>
      <aside className="art">
        <div className="registration">
          <span>UNTL / 01</span>
          <span>APPLICATION LIFECYCLE</span>
        </div>
        <Loom />
        <section>
          <h2>
            Temporary apps.
            <br />
            Lasting results.
          </h2>
          <p>Set a deadline. Share a link. Keep the work.</p>
        </section>
      </aside>
    </main>
  );
}
