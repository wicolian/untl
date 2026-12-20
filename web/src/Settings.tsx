import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Building2,
  CreditCard,
  Database,
  KeyRound,
  Palette,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { api } from "./api";
import { Billing } from "./Billing";
import { BrandSettings } from "./BrandSettings";
import { useRole, VIEWER_NOTE } from "./role";
import Members from "./Members";
import { plural } from "./plural";
import type { ReceiptsData } from "./v2types";
import type { State } from "./types";
import "./settings.css";

const Nexus = lazy(() => import("./Nexus"));

// Settings, grouped by what an owner came to do. One section shows at a
// time; the left nav (a row of tabs on a phone) switches between them and
// the address keeps the choice, so a link can open the right one.

export type SettingsSection =
  | "workspace"
  | "people"
  | "data"
  | "brand"
  | "billing"
  | "advanced";

const sections: {
  id: SettingsSection;
  label: string;
  lede: string;
  icon: typeof Users;
}[] = [
  {
    id: "workspace",
    label: "Workspace",
    lede: "Your account and the AI model that builds your apps.",
    icon: Building2,
  },
  {
    id: "people",
    label: "People",
    lede: "Who works here and what each person may change.",
    icon: Users,
  },
  {
    id: "data",
    label: "Connections",
    lede: "Where apps read from, and the keys that let other tools in.",
    icon: Database,
  },
  {
    id: "brand",
    label: "Brand",
    lede: "How your apps look to the people you share them with.",
    icon: Palette,
  },
  {
    id: "billing",
    label: "Billing",
    lede: "Your plan and what this month has used.",
    icon: CreditCard,
  },
  {
    id: "advanced",
    label: "Advanced",
    lede: "Stand-ins and guided workflows. Most workspaces never need these.",
    icon: SlidersHorizontal,
  },
];

// Old addresses (#data, #nexus, #settings/keys and so on) still open the
// section that now holds what they pointed at.
const aliases: Record<string, SettingsSection> = {
  data: "data",
  connections: "data",
  slack: "data",
  agents: "data",
  nexus: "workspace",
  keys: "workspace",
  account: "workspace",
  members: "people",
  plan: "billing",
  standins: "advanced",
  workflows: "advanced",
};

export function settingsSectionFor(page: string): SettingsSection {
  const raw = page.startsWith("settings/")
    ? page.slice(9).split("?")[0]
    : page === "settings"
      ? ""
      : page;
  if (sections.some((s) => s.id === raw)) return raw as SettingsSection;
  return aliases[raw] ?? "workspace";
}

export function isSettingsPage(page: string) {
  return (
    page === "settings" ||
    page.startsWith("settings/") ||
    page === "data" ||
    page === "nexus" ||
    page === "standins"
  );
}

function Group({
  title,
  lede,
  children,
  id,
}: {
  title: string;
  lede?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="set-group" id={id} aria-labelledby={id ? id + "-h" : undefined}>
      <div className="set-group-head">
        <h3 id={id ? id + "-h" : undefined}>{title}</h3>
        {lede && <p>{lede}</p>}
      </div>
      <div className="set-group-body">{children}</div>
    </section>
  );
}

// Model calls in one sentence. Nexus is named here and in the model choice
// below it, and nowhere else in Settings.
function ModelUsage({ details }: { details: ReactNode }) {
  const [data, setData] = useState<ReceiptsData | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    api<ReceiptsData>("/api/receipts")
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, []);
  if (error) return <p className="set-quiet">Usage is not available right now.</p>;
  if (!data) return <p className="set-quiet">Reading usage…</p>;
  const calls = data.receipts.length;
  const down = data.nexus?.state === "open";
  return (
    <div className="set-usage">
      {down && (
        <p role="status" className="set-warn">
          {data.nexus?.text ??
            "Nexus Auto is slow right now. Builds use the backup model until it recovers."}
        </p>
      )}
      <p>
        {calls === 0
          ? "No model calls yet. Templates and saved skills open without one."
          : `${plural(calls, "model call")} recently, ${data.totals.tokens.toLocaleString("en-US")} tokens${
              data.totals.costUsd != null ? `, $${data.totals.costUsd.toFixed(2)}` : ""
            }.`}
      </p>
      {calls > 0 && (
        <details className="set-details">
          <summary>See each call</summary>
          {details}
        </details>
      )}
    </div>
  );
}

export function SettingsPage({
  section,
  onSection,
  user,
  demo,
  runtime,
  nexusEnabled,
  slackLinked,
  connections,
  keys,
  slack,
  standins,
  onAgent,
  onWorkflows,
  onSources,
  onAccountId,
  onSignOut,
  busy,
}: {
  section: SettingsSection;
  onSection: (s: SettingsSection) => void;
  user: State["user"];
  demo: boolean;
  runtime?: string;
  nexusEnabled: boolean;
  slackLinked?: boolean;
  connections: ReactNode;
  keys: ReactNode;
  slack: ReactNode;
  standins: ReactNode;
  onAgent: () => void;
  onWorkflows: () => void;
  onSources: () => void;
  onAccountId: () => void;
  onSignOut: () => void;
  busy: string;
}) {
  const current = sections.find((s) => s.id === section) ?? sections[0];
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    // Keep focus with the person who switched sections by keyboard.
    if (moved.current) heading.current?.focus({ preventScroll: true });
    moved.current = true;
    heading.current?.closest(".set-panel")?.scrollTo({ top: 0 });
    navRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [section]);
  const navRef = useRef<HTMLDivElement>(null);
  // Viewers read the workspace; every section that changes something shows one plain line.
  const viewer = useRole() === "viewer";
  const move = (dir: 1 | -1) => {
    const i = sections.findIndex((s) => s.id === current.id);
    const next = sections[(i + dir + sections.length) % sections.length];
    onSection(next.id);
    window.requestAnimationFrame(() =>
      navRef.current
        ?.querySelector<HTMLButtonElement>(`[data-section="${next.id}"]`)
        ?.focus(),
    );
  };

  let body: ReactNode;
  if (current.id === "workspace")
    body = (
      <>
        <Group
          id="set-account"
          title="Your account"
          lede={demo ? "Demo workspace, kept for 24 hours." : "Personal workspace. You own it."}
        >
          <dl className="set-facts">
            <div>
              <dt>Name</dt>
              <dd>{user.name}</dd>
            </div>
            {!demo && (
              <div>
                <dt>Email</dt>
                <dd>{user.email}</dd>
              </div>
            )}
          </dl>
          <div className="set-actions">
            {runtime === "aws" && (
              <button type="button" className="studio-tool" onClick={onAccountId}>
                Show account ID
              </button>
            )}
            <button type="button" className="studio-tool" disabled={!!busy} onClick={onSignOut}>
              {busy || "Sign out"}
            </button>
          </div>
        </Group>
        <Group
          id="set-model"
          title="AI model"
          lede={
            nexusEnabled
              ? "Untl builds and changes apps with Nexus Auto, the model this server runs. You can use your own model key instead."
              : "This server has no built-in model. Add your own model key to build and change apps."
          }
        >
          <ModelUsage
            details={
              <Suspense fallback={<p className="set-quiet">Opening calls…</p>}>
                <Nexus bare />
              </Suspense>
            }
          />
          {keys}
        </Group>
      </>
    );
  else if (current.id === "people")
    body = demo ? (
      <Group title="Only you can edit this demo" lede="In a team workspace you can invite people and choose who can build or view apps.">
        <p className="set-quiet">Want someone to try an app? Publish it and share the link.</p>
        <a className="u-link" href="#apps">View apps</a>
      </Group>
    ) : (
      <Group id="set-members" title="Members and roles">
        <Members />
      </Group>
    );
  else if (current.id === "data")
    body = (
      <>
        <Group
          id="set-connections"
          title="Sources"
          lede="Your product, a database or a list. Apps read from these and they stay when apps close."
        >
          {connections}
        </Group>
        <Group
          id="set-lists"
          title="Saved lists"
          lede="Rows you imported once and reuse across apps."
        >
          <div className="set-actions">
            <button type="button" className="studio-tool" onClick={onSources}>
              Manage lists
            </button>
          </div>
        </Group>
        <Group
          id="set-agents"
          title="Agent keys"
          lede="Let an outside agent or script build apps and record runs, with its own key."
        >
          <div className="set-actions">
            <button type="button" className="studio-tool" onClick={onAgent}>
              <KeyRound size={15} aria-hidden="true" />
              Connect an agent
            </button>
          </div>
        </Group>
        <Group
          id="set-slack"
          title={slackLinked ? "Slack, linked" : "Slack"}
          lede="Ask for an app in a Slack thread, then approve the plan before it goes out."
        >
          {slack}
        </Group>
      </>
    );
  else if (current.id === "brand") body = <BrandSettings />;
  else if (current.id === "billing")
    body = demo ? (
      <Group title="Your 24-hour demo is free" lede="You can build apps with Nexus Auto at no cost. Planning an app does not use a build.">
        <p className="set-quiet">In a paid workspace, this page shows your plan and monthly usage.</p>
        <a className="u-link" href="#settings/workspace">View model usage</a>
      </Group>
    ) : <Billing />;
  else
    body = (
      <>
        <Group
          id="set-standins"
          title="Stand-ins"
          lede="Keep a job moving while its usual tool is down. A stand-in ends when the tool is back."
        >
          {standins}
        </Group>
        <Group
          id="set-workflows"
          title="Guided workflows"
          lede="Reviews, check-in and awards that run from a saved list."
        >
          <div className="set-actions">
            <button type="button" className="studio-tool" onClick={onWorkflows}>
              Open guided workflows
            </button>
          </div>
        </Group>
      </>
    );

  if (viewer && current.id !== "workspace" && current.id !== "people")
    body = <p className="set-quiet">{VIEWER_NOTE}</p>;
  return (
    <section className="library settings-page set">
      <h1 className="set-title">Settings</h1>
      <div className="set-shell">
        <nav className="set-nav" aria-label="Settings sections">
          <div
            ref={navRef}
            role="tablist"
            aria-orientation="vertical"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                e.preventDefault();
                move(1);
              } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                e.preventDefault();
                move(-1);
              }
            }}
          >
            {sections.map((s) => {
              const Icon = s.icon;
              const on = s.id === current.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  data-section={s.id}
                  id={"set-tab-" + s.id}
                  aria-selected={on}
                  aria-controls="set-panel"
                  tabIndex={on ? 0 : -1}
                  className={on ? "active" : ""}
                  onClick={() => onSection(s.id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  {s.label}
                </button>
              );
            })}
          </div>
        </nav>
        <div
          className="set-panel"
          id="set-panel"
          role="tabpanel"
          aria-labelledby={"set-tab-" + current.id}
        >
          <header className="set-panel-head">
            <h2 ref={heading} tabIndex={-1}>
              {current.label}
            </h2>
            <p>{current.lede}</p>
          </header>
          <div className={"set-body is-" + current.id}>{body}</div>
        </div>
      </div>
    </section>
  );
}

