import { useState } from "react";
import { api } from "./api";
import type { AppRun } from "./v2types";

// Opening the live app again would discard unsaved form fields. Read a separate
// owner snapshot for the download instead. A closed app's rows cannot change.
export function useResultDownload() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function downloadLatest(
    button: HTMLButtonElement,
    app: AppRun,
    save: (latest: AppRun) => void,
  ) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const latest = app.closedAt
        ? app
        : await api<AppRun>("/api/apps/" + app.id);
      if (!button.isConnected) return;
      if (latest.id !== app.id || latest.version < app.version) {
        throw Error("Could not confirm the latest results. Try again.");
      }
      save(latest);
    } catch (e) {
      setError((e as Error).message || "Download failed. Try again.");
    } finally {
      setPending(false);
    }
  }
  return { pending, error, downloadLatest };
}
