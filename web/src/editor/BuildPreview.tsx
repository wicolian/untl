import { useEffect, useState } from "react";
import type { AgentStep } from "../agentBuild";
import { buildStages } from "./buildStages";

// The last good bundle stays on screen during edits, failed builds and slow
// reads. Detaching a run invalidates pending reads, including on a new draft.
export function useBuildPreview(run: { controller: AbortController; work?: AgentStep[] } | null) {
  const [shown, show] = useState<{ controller: AbortController; html: string }>();
  const controller = run?.controller;
  const url = run?.work?.findLast(step => step.previewUrl)?.previewUrl;
  useEffect(() => {
    if (!controller || !url) {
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
      if (!read.signal.aborted && !controller.signal.aborted && typeof html === "string" && html)
        show({ controller, html });
    }).catch(() => {
      // An expired or superseded preview never interrupts the build.
    });
    return () => read.abort();
  }, [controller, url]);
  return shown && shown.controller === controller ? shown.html : undefined;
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
