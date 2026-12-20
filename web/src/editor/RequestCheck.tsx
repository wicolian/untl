import { GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import "./asks.css";

// Shown in the build chat when a change request looks like a new app.
// The person picks one: start it as a new app, or change this app anyway.
export function RequestCheck({
  title,
  busy,
  onStartNew,
  onChangeAnyway,
}: {
  title: string;
  busy?: boolean;
  onStartNew: () => void;
  onChangeAnyway: () => void;
}) {
  return (
    <section className="ask" aria-label="New app check">
      <header className="ask-head">
        <span className="ask-icon" aria-hidden="true">
          <GitBranch size={14} />
        </span>
        <h3>This looks like a new app, not a change to {title}.</h3>
      </header>
      <div className="ask-actions">
        <Button type="button" size="sm" disabled={busy} onClick={onStartNew}>
          Start it as a new app
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={onChangeAnyway}
        >
          Change this app anyway
        </Button>
      </div>
    </section>
  );
}
