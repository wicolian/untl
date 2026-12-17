import { ChevronRight, Layers3 } from "lucide-react";
import type { AppSummary } from "./v2types";

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export default function CustomList({
  apps,
  open,
}: {
  apps: AppSummary[];
  open: (id: string) => void;
}) {
  if (!apps.length) return null;
  return (
    <div className="run-list">
      {apps.map((app) => (
        <button key={app.id} onClick={() => open(app.id)}>
          <span className="u-tile">
            <Layers3 />
          </span>
          <span className="run-name">
            {app.title}
            <small>
              {app.closedAt
                ? "Closed " + date(app.closedAt)
                : "Until " + date(app.deadline)}{" "}
              ·{" "}
              {app.deleteAfter
                ? "Deletes " + date(app.deleteAfter)
                : "View results"}
            </small>
          </span>
          <span className={"tag " + (app.closedAt ? "closed" : "live")}>
            {app.closedAt ? "Closed" : "Live"}
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
  );
}
