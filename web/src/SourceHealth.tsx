import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import "./connect.css";

export type HealthStatus =
  | "ok"
  | "expired"
  | "failing"
  | "schema_changed"
  | "missing";

export type SourceHealthEntry = {
  id: string;
  name: string;
  status: HealthStatus;
  label: string;
  detail: string;
};

const LABELS: Record<HealthStatus, string> = {
  ok: "Working",
  expired: "Sign-in expired",
  failing: "Failing",
  schema_changed: "Schema changed",
  missing: "Not connected",
};

export function healthLabel(status: HealthStatus): string {
  return LABELS[status] ?? "Not checked";
}

/** A small status dot. Other pages can import it to show a source's health. */
export function HealthDot({
  status,
  title,
}: {
  status: HealthStatus;
  title?: string;
}) {
  if (status === "missing") return null;
  const text = title ?? healthLabel(status);
  return (
    <span
      className={`sh-dot sh-${status}`}
      role="img"
      aria-label={text}
      title={text}
    />
  );
}

/** Load every source's health; `refresh` runs the live checks again. */
export function useSourceHealth() {
  const [sources, setSources] = useState<SourceHealthEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const out = await api<{ sources: SourceHealthEntry[] }>(
        "/api/sources/health",
      );
      setSources(out.sources);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check sources.");
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const byId = useCallback(
    (id: string | undefined) =>
      id ? sources?.find((s) => s.id === id) : undefined,
    [sources],
  );
  return { sources, byId, busy, error, refresh: load };
}
