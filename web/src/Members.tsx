import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, ApiError } from "./api";
import { copyText } from "./clipboard";

type Role = "owner" | "builder" | "viewer";
type Member = { user: number; name: string; email: string; role: Role; creator: boolean };
type View = {
  workspace: { id: number; name: string };
  you: number;
  role: Role;
  members: Member[];
  invites: { email: string; role: Role; expires: number }[];
};

// Hosted workspaces have string ids ("own" or a shared scope); self-hosted ids are numbers.
type Workspace = { id: number | string; name: string; role: Role; active: boolean };

type Sso = { issuer: string; clientId: string; domain: string; joinAsViewer: boolean; updated: number };

const roleHelp: Record<Role, string> = {
  owner: "Everything, including members, billing and domains",
  builder: "Builds, publishes and closes apps, connects lists, links the map",
  viewer: "Reads apps, the map and results; changes nothing",
};

function RolePicker({
  value,
  onChange,
  label,
  disabled,
}: {
  value: Role;
  onChange: (r: Role) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Role)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="w-32">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(["owner", "builder", "viewer"] as Role[]).map((r) => (
          <SelectItem key={r} value={r}>
            {r[0].toUpperCase() + r.slice(1)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// Settings > Members: the owner invites people by email with a role, copies
// the one-time link, changes roles and removes people. Others see the list.
export default function Members() {
  const [view, setView] = useState<View>();
  const [hidden, hide] = useState(false);
  const [error, fail] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("builder");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState("");
  const [busy, wait] = useState(false);
  const [spaces, setSpaces] = useState<Workspace[]>([]);

  useEffect(() => {
    api<{ workspaces: Workspace[] }>("/api/workspaces")
      .then((w) => setSpaces(w.workspaces))
      .catch(() => {});
    api<View>("/api/members")
      .then(setView)
      .catch((e: ApiError) => (e.status === 404 ? hide(true) : fail(e.message)));
  }, []);

  async function run(path: string, body: unknown) {
    wait(true);
    fail("");
    try {
      setView(await api<View>(path, body));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    wait(true);
    fail("");
    setCopied(false);
    try {
      const out = await api<{ link: string; emailed?: boolean }>("/api/members/invite", { email, role });
      setLink(location.origin + out.link);
      setSent(out.emailed ? email : "");
      setEmail("");
      setView(await api<View>("/api/members"));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }

  if (hidden) return <p className="settings-note">This workspace has one owner.</p>;
  if (!view) return error ? <p role="alert">{error}</p> : null;
  const owner = view.role === "owner";

  return (
    <div className="flex flex-col gap-4">
      <p className="settings-note">
        Invite your team. Members are always free.
      </p>
      <p className="settings-note">
        You are {view.role === "owner" ? "an owner" : `a ${view.role}`} of{" "}
        {view.workspace.id === view.you ? "this workspace" : `${view.workspace.name}'s workspace`}.{" "}
        {roleHelp[view.role]}.
      </p>
      {spaces.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="settings-note">Your workspaces:</span>
          {spaces.map((w) => (
            <Button
              key={w.id}
              variant={w.active ? "secondary" : "outline"}
              aria-current={w.active ? "true" : undefined}
              title={w.active ? "You are working here now" : `Open ${w.name}`}
              disabled={busy}
              onClick={async () => {
                if (w.active) return;
                wait(true);
                try {
                  await api("/api/workspaces/switch", { workspace: w.id });
                  location.reload();
                } catch (e) {
                  fail((e as Error).message);
                  wait(false);
                }
              }}
            >
              {w.name} ({w.role}){w.active ? ", open now" : ""}
            </Button>
          ))}
        </div>
      )}
      {owner && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={invite}>
          <Input
            type="email"
            required
            aria-label="Email to invite"
            placeholder="teammate@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="max-w-72"
          />
          <RolePicker value={role} onChange={setRole} label="Role for the invite" />
          <Button type="submit" disabled={busy || !email}>
            Invite
          </Button>
        </form>
      )}
      {owner && <p className="settings-note">{roleHelp[role]}.</p>}
      {link && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="settings-note">
            {sent
              ? `We emailed the invite to ${sent}. You can also send this link yourself. It works once, for that email, for 7 days.`
              : "Send this link to the person. It works once, for that email, for 7 days."}
          </p>
          <Button
            variant="outline"
            onClick={() =>
              copyText(link).then((ok) =>
                ok ? setCopied(true) : fail("Clipboard access is unavailable. Allow copying and retry."),
              )
            }
          >
            {copied ? "Copied" : "Copy invite link"}
          </Button>
        </div>
      )}
      <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
        {view.members.map((m) => (
          <li key={m.user} className="flex flex-wrap items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate">
                {m.name}
                {m.user === view.you && <span className="settings-note"> (you)</span>}
              </div>
              <div className="settings-note truncate">{m.email}</div>
            </div>
            {owner && !m.creator ? (
              <>
                <RolePicker
                  value={m.role}
                  label={`Role for ${m.name}`}
                  disabled={busy}
                  onChange={(r) => run("/api/members/role", { user: m.user, role: r })}
                />
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run("/api/members/remove", { user: m.user })}
                >
                  Remove
                </Button>
              </>
            ) : (
              <Badge variant="secondary">
                {m.creator ? "Owner, created the workspace" : m.role}
              </Badge>
            )}
          </li>
        ))}
        {view.invites.map((i) => (
          <li key={i.email} className="flex flex-wrap items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate">{i.email}</div>
              <div className="settings-note">
                Invited as {i.role}, link open until {new Date(i.expires).toLocaleDateString()}
              </div>
            </div>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => run("/api/members/invites/revoke", { email: i.email })}
            >
              Cancel invite
            </Button>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
      {owner && <SingleSignOn />}
      {owner && <AuditExport />}
    </div>
  );
}

// Owner only. Self-hosted servers sign people in through the company's OIDC
// identity provider. Hosted Untl answers 404 (SSO_UNAVAILABLE) for now.
function SingleSignOn() {
  const [sso, setSso] = useState<Sso | null>();
  const [hidden, hide] = useState(false);
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [domain, setDomain] = useState("");
  const [join, setJoin] = useState(false);
  const [error, fail] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, wait] = useState(false);

  function load(s: Sso | null) {
    setSso(s);
    setIssuer(s?.issuer ?? "");
    setClientId(s?.clientId ?? "");
    setDomain(s?.domain ?? "");
    setJoin(s?.joinAsViewer ?? false);
    setSecret("");
  }

  useEffect(() => {
    api<{ sso: Sso | null }>("/api/sso")
      .then((o) => load(o.sso))
      .catch((e: ApiError) => (e.status === 404 ? hide(true) : fail(e.message)));
  }, []);

  async function send(path: string, body: unknown) {
    wait(true);
    fail("");
    setSaved(false);
    try {
      const o = await api<{ sso: Sso | null }>(path, body);
      load(o.sso);
      setSaved(true);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }

  if (hidden) {
    return (
      <section className="flex flex-col gap-1 border-t border-border pt-5">
        <h3 className="m-0 text-base font-semibold text-foreground">Single sign-on</h3>
        <p className="settings-note">
          SSO comes with the Enterprise plan and self-hosted Untl. Contact us to turn it on.
        </p>
      </section>
    );
  }
  if (sso === undefined) return error ? <p role="alert">{error}</p> : null;
  const redirect = `${location.origin}/api/sso/callback`;

  return (
    <section className="flex flex-col gap-3 border-t border-border pt-5">
      <div className="grid gap-1">
        <h3 className="m-0 text-base font-semibold text-foreground">Single sign-on</h3>
        <p className="settings-note">
          {sso
            ? `People with an @${sso.domain} email sign in through your identity provider.`
            : "Let people sign in with your company identity provider (OIDC)."}{" "}
          Add this redirect URL in your provider: <code>{redirect}</code>
        </p>
      </div>
      <form
        className="grid max-w-xl gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          send("/api/sso", { issuer, clientId, clientSecret: secret, domain, joinAsViewer: join });
        }}
      >
        <div className="grid gap-1">
          <Label htmlFor="sso-issuer">Issuer URL</Label>
          <Input id="sso-issuer" required placeholder="https://login.example.com"
            value={issuer} onChange={(e) => setIssuer(e.target.value)} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="sso-client">Client ID</Label>
          <Input id="sso-client" required value={clientId} onChange={(e) => setClientId(e.target.value)} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="sso-secret">Client secret</Label>
          <Input id="sso-secret" type="password" autoComplete="off" required={!sso}
            placeholder={sso ? "Saved. Leave empty to keep it." : ""}
            value={secret} onChange={(e) => setSecret(e.target.value)} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="sso-domain">Email domain</Label>
          <Input id="sso-domain" required placeholder="example.com"
            value={domain} onChange={(e) => setDomain(e.target.value)} />
        </div>
        <div className="flex items-center gap-2">
          <Switch id="sso-join" checked={join} onCheckedChange={setJoin} />
          <Label htmlFor="sso-join">New people from this domain join as viewers</Label>
        </div>
        <p className="settings-note">
          {join
            ? "Anyone who signs in with this domain gets the viewer role."
            : "Only people you invited can sign in with SSO."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy}>
            {sso ? "Save changes" : "Turn on SSO"}
          </Button>
          {sso && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => send("/api/sso/remove", {})}>
              Turn off SSO
            </Button>
          )}
          {saved && <span className="settings-note">Saved.</span>}
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

type AuditEvent = { at: number; time: string; actor: string; event: string; detail: string };

// A local calendar date (yyyy-mm-dd), `offset` days from today.
function day(offset: number) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function download(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Owner only: member changes, sign-ins and access changes for a date range,
// as CSV or JSON.
function AuditExport() {
  const [from, setFrom] = useState(day(-30));
  const [to, setTo] = useState(day(0));
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [count, setCount] = useState<number>();

  async function get(kind: "csv" | "json") {
    wait(true);
    fail("");
    try {
      const start = new Date(from + "T00:00:00").getTime();
      const end = new Date(to + "T00:00:00").getTime() + 86_400_000;
      const out = await api<{ events: AuditEvent[]; csv: string }>("/api/members/audit", { from: start, to: end });
      setCount(out.events.length);
      const name = `untl-audit-${from}-to-${to}.${kind}`;
      if (kind === "csv") download(name, "text/csv", out.csv);
      else download(name, "application/json", JSON.stringify(out.events, null, 2));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 border-t border-border pt-5">
      <div className="grid gap-1">
        <h3 className="m-0 text-base font-medium">Audit log</h3>
        <p className="settings-note">
          Download who joined, left or changed roles, who signed in, and changes to sign-in settings.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <Label htmlFor="audit-from">From</Label>
          <Input id="audit-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="audit-to">To</Label>
          <Input id="audit-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Button variant="outline" disabled={busy || !from || !to} onClick={() => get("csv")}>
          Download CSV
        </Button>
        <Button variant="outline" disabled={busy || !from || !to} onClick={() => get("json")}>
          Download JSON
        </Button>
      </div>
      {count !== undefined && (
        <p className="settings-note">{count === 1 ? "1 event" : `${count} events`} in this range.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
