import { useEffect, useState } from "react";
import { api } from "./api";
import { Link2Off } from "lucide-react";
import "./people2.css";

type RecordData = {
  displayName: string;
  role: string;
  verifiedRole: boolean;
  job: { title: string; kind: string };
  evidence: {
    source: string;
    done: number;
    total: number;
    completed: boolean;
  };
  items: string[] | null;
  note: string;
};

export default function RecordView({ token }: { token: string }) {
  const [record, setRecord] = useState<RecordData | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    api<{ record: RecordData }>(`/api/record/${encodeURIComponent(token)}`)
      .then((data) => setRecord(data.record))
      .catch(() => setMissing(true));
  }, [token]);

  if (missing) {
    return (
      <main className="rec-page">
        <div className="rec-card rec-missing">
          <Link2Off size={20} aria-hidden="true" />
          <h1>This shared record is not available</h1>
          <p>The participant stopped sharing it or deleted it.</p>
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
        <dl className="rec-grid">
          <dt>Job</dt>
          <dd>{record.job.title}</dd>
          <dt>Role</dt>
          <dd>
            {record.role}
            {record.verifiedRole && (
              <span className="rec-pill">Verified by Untl</span>
            )}
          </dd>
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
        <p className="rec-foot">
          Only what the participant chose to share appears here. They can stop
          sharing or delete this record at any time.
        </p>
      </div>
    </main>
  );
}
