import { clearPreview } from "./previewStore";
import { deleteAppChat } from "./chatStore";
import { useWorkspaceId } from "./role";
import { Select } from "@/ui/Select";
import { useRef, useState } from "react";
import { Archive, CalendarClock, Download, Trash2, X } from "lucide-react";
import { api } from "./api";
import type { AppRun } from "./v2types";
import "./retention.css";
import { openDialog } from "./dialog";

export function period(days?: number) {
  return days
    ? days + (days === 1 ? " day" : " days") + " after close"
    : "Until you delete it";
}

function Frame({
  title,
  children,
  onClose,
  busy,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  busy: boolean;
}) {
  return (
    <dialog
      className="u-dialog retention"
      aria-label={title}
      ref={(node) => {
        if (node && !node.open) openDialog(node);
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <button
        type="button"
        className="u-icon u-close"
        aria-label="Close"
        disabled={busy}
        onClick={onClose}
      >
        <X size={17} />
      </button>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

export function RetentionSettings({
  current,
  refresh,
}: {
  current: number;
  refresh: () => Promise<void>;
}) {
  const [selected, choose] = useState(current);
  const [open, show] = useState(false);
  const [busy, mark] = useState(false);
  const [error, fail] = useState("");
  const [updated, notice] = useState(false);
  const prior = useRef(current);
  async function apply() {
    if (busy || selected === current) return;
    mark(true);
    fail("");
    try {
      await api("/api/retention", { days: selected, previous: prior.current });
      await refresh();
      notice(true);
      show(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      mark(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="archive-setting"
        aria-label="Archive settings"
        onClick={() => {
          prior.current = current;
          choose(current);
          fail("");
          notice(false);
          show(true);
        }}
      >
        <Archive size={16} />
        <span>Archive settings</span>
        <small role="status">
          {updated ? "Saved · " : ""}
          {current ? period(current) : "Keep until deleted"}
        </small>
      </button>
      {open && (
        <Frame title="Archive settings" busy={busy} onClose={() => show(false)}>
          <p>
            Guest access ends when an app closes. Choose how long to keep its
            results and source in this workspace.
          </p>
          <label>
            Keep new app archives for
            <Select
              value={selected}
              onValueChange={(nextValue) => choose(+nextValue)}
              disabled={busy}
            >
              {[0, 1, 7, 30, 90].map((n) => (
                <option key={n} value={n}>
                  {period(n)}
                </option>
              ))}
            </Select>
          </label>
          {selected > 0 && (
            <div className="archive-impact">
              <CalendarClock size={17} />
              <p>
                After {selected === 1 ? "one day" : selected + " days"}, Untl
                deletes the app, results and pending deliveries. You can’t undo
                this. Export anything you need before then.
              </p>
            </div>
          )}
          <p>
            Only new Studio and Slack apps use this setting. Existing apps,
            guided workflows, stand-ins, source datasets and saved skills stay
            as they are.
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="studio-footer">
            <button
              className="u-link"
              onClick={() => show(false)}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="u-primary"
              onClick={apply}
              disabled={selected === current || busy}
            >
              {busy
                ? "Saving…"
                : selected
                  ? "Set automatic deletion"
                  : "Keep until deleted"}
            </button>
          </div>
        </Frame>
      )}
    </>
  );
}

export function ArchiveControls({
  app,
  onDeleted,
  exportFile,
}: {
  app: AppRun;
  onDeleted: () => void;
  exportFile: () => void;
}) {
  const [open, show] = useState(false);
  const [text, type] = useState("");
  const [busy, mark] = useState(false);
  const [error, fail] = useState("");
  const workspace = useWorkspaceId();
  const at = app.deleteAfter;
  const when = at
    ? new Date(at).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
  async function erase() {
    if (busy || text !== "DELETE") return;
    mark(true);
    fail("");
    try {
      await api("/api/apps/" + app.id + "/delete", {
        version: app.version,
        confirm: text,
      });
      if (app.project) await clearPreview(workspace, app.project);
      await deleteAppChat(workspace, app.id);
      onDeleted();
    } catch (e) {
      fail((e as Error).message);
      mark(false);
    }
  }
  return (
    <>
      <section className="archive-tools" aria-label="Archive retention">
        <Archive size={18} />
        <div>
          <strong>
            {at
              ? "Scheduled for deletion on " + when
              : "Kept until you delete it"}
          </strong>
          <p>
            Download the app and its results as JSON. Treat this file as
            private.
          </p>
        </div>
        <button type="button" className="studio-tool" onClick={exportFile}>
          <Download size={15} />
          Export archive
        </button>
        <button
          type="button"
          className="archive-delete"
          onClick={() => {
            type("");
            fail("");
            show(true);
          }}
        >
          <Trash2 size={15} />
          Delete archive
        </button>
      </section>
      {open && (
        <Frame
          title="Delete this archive?"
          onClose={() => show(false)}
          busy={busy}
        >
          <p>
            This permanently removes <strong>{app.title}</strong>, its source,
            attached snapshot, results, access history and queued deliveries.
            Other apps and saved datasets stay available.
          </p>
          <p>
            Copies already downloaded or sent to other tools can’t be recalled.
            A delivery already in progress may still finish.
          </p>
          <button type="button" className="studio-tool" onClick={exportFile}>
            <Download size={15} />
            Export archive first
          </button>
          <label>
            Type DELETE to confirm
            <input
              autoComplete="off"
              spellCheck={false}
              value={text}
              disabled={busy}
              onChange={(e) => type(e.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="studio-footer">
            <button
              className="u-link"
              disabled={busy}
              onClick={() => show(false)}
            >
              Cancel
            </button>
            <button
              className="u-primary archive-confirm"
              disabled={busy || text !== "DELETE"}
              onClick={erase}
            >
              {busy ? "Deleting…" : "Delete permanently"}
            </button>
          </div>
        </Frame>
      )}
    </>
  );
}
