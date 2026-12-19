import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "./api";
import { Brand } from "./Account";

type Invite = { workspace: string; email: string; role: string };

// The page behind a one-time invite link. The person must be signed in with
// the invited email; the server checks it again when they join.
export default function InviteAccept({ token }: { token: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [error, fail] = useState("");
  const [signIn, askSignIn] = useState(false);
  const [busy, wait] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    api<Invite>(`/api/invites/${token}`)
      .then(setInvite)
      .catch((e: ApiError) =>
        fail(e.status === 410 ? "This invite link was used or has expired. Ask the owner for a new one." : e.message),
      );
  }, [token]);

  async function join() {
    wait(true);
    fail("");
    try {
      await api(`/api/invites/${token}/accept`, {});
      location.href = "/";
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) askSignIn(true);
      else fail(err.message);
    } finally {
      wait(false);
    }
  }

  // A new account for the invited email. The invite token lets it through on
  // a server whose sign-up is closed; the server checks the email matches.
  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!invite) return;
    wait(true);
    fail("");
    try {
      await api("/api/signup", { name, email: invite.email, password, invite: token });
      await api(`/api/invites/${token}/accept`, {});
      location.href = "/";
    } catch (err) {
      fail((err as Error).message);
      wait(false);
    }
  }

  return (
    <main className="zero">
      <Brand />
      {invite && (
        <>
          <h1>Join {invite.workspace}</h1>
          <p>
            You are invited as a {invite.role}. Sign in with {invite.email} to join.
          </p>
          {signIn ? (
            <>
              <form className="flex flex-col gap-2 max-w-80" onSubmit={create}>
                <p>New here? Create your account for {invite.email}.</p>
                <Input required aria-label="Your name" placeholder="Your name"
                  value={name} onChange={(e) => setName(e.target.value)} />
                <Input required type="password" minLength={8} aria-label="Password"
                  placeholder="Password, at least 8 characters"
                  value={password} onChange={(e) => setPassword(e.target.value)} />
                <Button type="submit" disabled={busy}>Create account and join</Button>
              </form>
              <p>
                Already have an account? <a href="/">Sign in</a> with {invite.email}, then open this link again.
              </p>
            </>
          ) : (
            <Button onClick={join} disabled={busy}>
              Join workspace
            </Button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
