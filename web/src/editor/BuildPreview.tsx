import { useEffect, useState } from "react";
import type { AgentStep } from "../agentBuild";
import { parseAppFile } from "../appFile";
import type { PreviewTables } from "../frameBoot";
import { buildStages } from "./buildStages";

// The last good bundle stays on screen during edits, failed builds and slow
// reads. Detaching a run invalidates pending reads, including on a new draft.
export function useBuildPreview(run: { controller: AbortController; work?: AgentStep[] } | null) {
  const [shown, show] = useState<{
    controller: AbortController;
    url: string;
    html: string;
    preview?: PreviewTables;
  }>();
  const controller = run?.controller;
  const url = run?.work?.findLast(step => step.previewUrl)?.previewUrl;
  useEffect(() => {
    if (!controller || !url || !/^\/api\/agui\/runs\/[\w-]+\/events\?preview=\d+$/.test(url)) {
      show(undefined);
      return;
    }
    const read = new AbortController();
    void fetch(url, {
      signal: read.signal, mode: "same-origin", credentials: "same-origin",
      cache: "no-store", redirect: "error",
    }).then(async response => {
      if (!response.ok) return;
      const { html } = await response.json();
      if (read.signal.aborted || controller.signal.aborted || typeof html !== "string" || !html) return;
      // Run only the frame's in-memory table simulation. No live data writes,
      // server actions or external calls are wired to an intermediate bundle.
      const file = parseAppFile(html);
      show({
        controller, url, html: file.html,
        preview: file.tables || file.functions ? {
          tables: file.tables, functions: file.functions as PreviewTables["functions"],
        } : undefined,
      });
    }).catch(() => {
      // An expired or superseded preview never interrupts the build.
    });
    return () => read.abort();
  }, [controller, url]);
  return shown && shown.controller === controller ? shown : undefined;
}

export function Updating() {
  return <span role="status" className="ed-preview-status"><span className="ed-pulse" />Updating…</span>;
}

export function PreviewSkeleton({ steps }: { steps?: AgentStep[] }) {
  const stage = buildStages(steps ?? []).at(-1);
  return (
    <div className="ed-skeleton" role="status">
      <div className="ed-wireframe" aria-hidden="true">
        <aside><i /><i /><i /><i /><i /></aside>
        <section><i /><b><i /><i /><i /></b><i /><i /><i /></section>
      </div>
      <span className="ed-preview-status">
        <span className="ed-pulse" />
        {stage?.fixed ? "Preparing preview" : stage?.phase ?? "Planning"}
      </span>
    </div>
  );
}
