import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { Link2Off } from "lucide-react";
import "./limited.css";

type Limited = {
  person: string;
  purpose: string;
  fields: string[];
  expiresAt: number;
  title: string | null;
  rows: Record<string, unknown>[];
  notice: string;
};

const LABELS: Record<string, string> = {
  title: "Item title",
  team: "Team",
  detail: "Detail",
  rank: "Rank",
  complete: "Complete",
};

function value(key: string, v: unknown) {
  if (key === "complete") return v ? "Yes" : "No";
  if (v === null || v === undefined || v === "") return "—";
  return String(v);
}

export default function LimitedView({ token }: { token: string }) {
  const [data, setData] = useState<Limited | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(
    null,
  );

  useEffect(() => {
    api<Limited>(`/api/limited/${encodeURIComponent(token)}`)
      .then(setData)
      .catch((e: unknown) => {
        if (e instanceof ApiError)
          setError({ status: e.status, message: e.message });
        else
          setError({ status: 0, message: "This page could not load." });
      });
  }, [token]);

  if (error) {
    return (
      <main className="lim-page">
        <div className="lim-card lim-empty">
          <Link2Off size={20} aria-hidden="true" />
          <h1>
            {error.status === 410
              ? "This access link has ended"
              : "This access link is not available"}
          </h1>
          <p>
            {error.status === 410
              ? "The end date passed or the owner deleted the record."
              : "Check the full link, or ask the owner for a new one."}
          </p>
        </div>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="lim-page">
        <div className="lim-card lim-empty">
          <p role="status">Opening the shared record…</p>
        </div>
      </main>
    );
  }
  return (
    <main className="lim-page">
      <div className="lim-card">
        <p className="lim-kicker">Shared record for {data.person}</p>
        <h1>{data.title || "Shared record"}</h1>
        <p className="lim-notice">{data.notice}</p>
        <p className="lim-meta">
          Purpose: {data.purpose} · Access ends{" "}
          {new Date(data.expiresAt).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
          {" · "}
          {data.rows.length} {data.rows.length === 1 ? "row" : "rows"}
        </p>
        {data.rows.length === 0 ? (
          <p>No records to show.</p>
        ) : (
          <div className="lim-table-wrap">
            <table className="lim-table">
              <thead>
                <tr>
                  {data.fields.map((f) => (
                    <th key={f} scope="col">
                      {LABELS[f] || f}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row, i) => (
                  <tr key={i}>
                    {data.fields.map((f) => (
                      <td key={f}>{value(f, row[f])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="lim-foot">
          Only the fields chosen by the owner are shown. This link is personal.
        </p>
      </div>
    </main>
  );
}
