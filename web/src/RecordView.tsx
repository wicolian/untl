import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { Link2Off } from "lucide-react";
import "./people2.css";

type RecordData = {
  displayName: string;
  role: string;
  verifiedRole: boolean;
  verificationNote: string;
  job: { title: string; kind: string };
  evidence: {
    source: string;
    done: number;
    total: number;
    completed: boolean;
  };
  items: string[] | null;
  note: string;
  shareExpiresAt: number | null;
};

export default function RecordView({ token }: { token: string }) {
  const [record, setRecord] = useState<RecordData | null>(null);
  const [missing, setMissing] = useState<"gone" | "notfound" | null>(null);

  useEffect(() => {
    api<{ record: RecordData }>(`/api/record/${encodeURIComponent(token)}`)
      .then((data) => setRecord(data.record))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 410) setMissing("gone");
        else setMissing("notfound");
      });
  }, [token]);

  if (missing) {
    return (
      <main className="rec-page">
        <div className="rec-card rec-missing">
          <Link2Off size={20} aria-hidden="true" />
          <h1>
            {missing === "gone"
              ? "This shared link has ended"
              : "This shared record is not available"}
          </h1>
          <p>
            {missing === "gone"
              ? "The 30-day share link ended or the participant turned sharing off."
              : "The participant stopped sharing it or deleted it."}
          </p>
        </div>
      </main>
    );
  }
  if (!record) {
    return (
      <main className="rec-page">
        <div className="rec-card rec-missing">
          <p role="status">Opening the shared record…</p>
        </div>
      </main>
    );
  }
  return (
    <main className="rec-page">
      <div className="rec-card">
        <p className="rec-kicker">Shared by the participant</p>
        <h1>{record.displayName}</h1>
        <p className="rec-verify">
          Role and counts come from answers saved in Untl. Untl does not check
          who the person is.
        </p>
        <dl className="rec-grid">
          <dt>Job</dt>
          <dd>{record.job.title}</dd>
          <dt>Role</dt>
          <dd>{record.role}</dd>
          <dt>Evidence source</dt>
          <dd>
            {record.evidence.source}: {record.evidence.done} of{" "}
            {record.evidence.total} answers saved
            {record.evidence.completed ? " · completed" : " · not finished"}
          </dd>
          {record.items && (
            <>
              <dt>Item titles</dt>
              <dd>{record.items.length ? record.items.join(", ") : "None"}</dd>
            </>
          )}
          {record.note && (
            <>
              <dt>Note</dt>
              <dd>{record.note}</dd>
            </>
          )}
        </dl>
        {record.shareExpiresAt && (
          <p className="rec-foot">
            This shared link ends{" "}
            {new Date(record.shareExpiresAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
            .
          </p>
        )}
        <p className="rec-foot">
          Only what the participant chose to share appears here. They can stop
          sharing or delete this record at any time.
        </p>
      </div>
    </main>
  );
}
