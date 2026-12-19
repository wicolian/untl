import { useEffect, useRef, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { api } from "./api";
import { closeDialog, openDialog } from "./dialog";
import { AddDataSteps } from "./Connections";
import type { ContextData, Dataset } from "./v2types";
import { track } from "./analytics";

/**
 * Add a source without leaving the business map. A sheet slides over the
 * right side of the map with the same steps as Settings > Connections:
 * choose a source, read a sample, approve fields, save. When it is saved the
 * sheet closes and the map shows the new source, focused.
 */
export default function MapConnect({
  onClose,
  onSaved,
  onMore,
}: {
  onClose: () => void;
  /** The new source, saved. Reload the map and focus it. */
  onSaved: (d: Dataset) => void;
  /** Product views and other connections still live in Settings. */
  onMore?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [taken, setTaken] = useState<string[]>([]);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) openDialog(d);
    return () => {
      if (d?.open) closeDialog(d);
    };
  }, []);
  // Names in use, so the review step can warn before the server refuses.
  useEffect(() => {
    let alive = true;
    api<ContextData>("/api/context")
      .then((c) => {
        if (!alive) return;
        setTaken(
          [...c.datasets, ...(c.products ?? [])].map((d) => d.name.toLowerCase()),
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="cx-dialog mc-sheet"
      aria-label="Add a source"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the dimmed map behind the sheet closes it.
        if (e.target === ref.current) onClose();
      }}
    >
      <button className="u-icon cx-close" aria-label="Close" onClick={onClose}>
        <X size={18} />
      </button>
      <AddDataSteps
        taken={taken}
        title="Add a source"
        sub="It shows on the map as soon as you save it. Then drag from one of its fields to another source to link them."
        onSaved={async (d) => {
          track("map_source_added", { provider: d.provider });
          onSaved(d);
        }}
        footer={
          onMore && (
            <p className="mc-more">
              Syncing from your own product, or a source not listed here?
              <button type="button" className="u-link" onClick={onMore}>
                Open Connections
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </p>
          )
        }
      />
    </dialog>
  );
}
