import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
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

type Workspace = { id: number; name: string; role: Role; active: boolean };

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
      const out = await api<{ link: string }>("/api/members/invite", { email, role });
      setLink(location.origin + out.link);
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
              disabled={busy || w.active}
              onClick={async () => {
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
              {w.name} ({w.role})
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
            Send this link to the person. It works once, for that email, for 7 days.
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
    </div>
  );
}
