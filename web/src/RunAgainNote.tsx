import { useMemo } from "react";
import { dataChanges, lastRunRecap } from "./reuse";
import type { AppRun, Dataset } from "./v2types";
import "./again.css";

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export default function RunAgainNote({
  app,
  datasets,
}: {
  app: AppRun;
  datasets: Dataset[];
}) {
  const recap = useMemo(() => lastRunRecap(app), [app]);
  const changes = useMemo(() => dataChanges(app, datasets), [app, datasets]);
  return (
    <section className="again-note" aria-label="Last time">
      <div className="again-note-head">
        <h2>Last time</h2>
        <small>
          {app.closedAt
            ? "Closed " + date(app.closedAt)
            : "Last deadline " + date(app.deadline)}
        </small>
      </div>
      {recap.changed.length > 0 && (
        <div>
          <h3>What changed</h3>
          <ul>
            {recap.changed.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3>What stayed unfinished</h3>
        {recap.unfinished.length ? (
          <ul>
            {recap.unfinished.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        ) : (
          <p>Nothing was left unfinished.</p>
        )}
      </div>
      {changes.length > 0 && (
        <div>
          <h3>Changed since last time</h3>
          <ul>
            {changes.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="again-note-foot">
        Access grants and results start fresh. Check the end time, then launch
        when you are ready.
      </p>
    </section>
  );
}
