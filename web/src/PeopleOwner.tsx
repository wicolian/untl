import { useCallback, useEffect, useState } from "react";
import type { Run } from "./types";
import { api } from "./api";
import "./people2.css";

export function PeopleOwner({ run }: { run: Run }) {
  const [allow, setAllow] = useState<boolean | null>(null);
  const [counts, setCounts] = useState<{ views: number; starts: number } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [setting, ref] = await Promise.all([
        api<{ allowItems: boolean }>(`/api/runs/${run.id}/record-settings`),
        api<{ views: number; starts: number }>(`/api/runs/${run.id}/referral`),
      ]);
      setAllow(setting.allowItems);
      setCounts(ref);
    } catch {
      setAllow(null);
    }
  }, [run.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async () => {
    if (busy || allow === null) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api<{ allowItems: boolean }>(
        `/api/runs/${run.id}/record-settings`,
        { allowItems: !allow },
      );
      setAllow(next.allowItems);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  };

  if (allow === null || !counts) return null;
  return (
    <section className="powner" aria-labelledby="powner-title">
      <h2 id="powner-title">Participant records and referrals</h2>
      <label className="powner-check">
        <input
          type="checkbox"
          checked={allow}
          disabled={busy}
          onChange={() => void toggle()}
        />
        Allow participants to include item titles in their private work record.
        Off by default. Turning this off also hides item titles from links that
        were already shared.
      </label>
      <p className="powner-count">
        Run your own: {counts.views} {counts.views === 1 ? "view" : "views"},{" "}
        {counts.starts} {counts.starts === 1 ? "start" : "starts"}. Only these
        two counts are kept; no data is copied and nobody is enrolled by it.
      </p>
      {error && <p className="powner-error">{error}</p>}
    </section>
  );
}
