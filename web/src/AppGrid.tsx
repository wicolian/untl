import type { Run } from "./types";
import type { AppSummary } from "./v2types";
import type { DraftProject } from "./AppLedger";
import basin from "./templates/starter-auroral-basin.webp?url";
import { TinyPreview } from "./PromptGallery";
import { UntilLine } from "./UntilLine";

// Show the shape of the app without executing user HTML or loading guest links.
function previewKind(title: string) {
  if (/approv|\breview|audit|check[ -]?in/i.test(title)) return "approval";
  if (/dashboard|report|usage|metrics/i.test(title)) return "dashboard";
  if (/sync|connect|integration/i.test(title)) return "integration";
  if (/poll|vote/i.test(title)) return "poll";
  if (/board|plan/i.test(title)) return "board";
  if (/portal|form|register/i.test(title)) return "portal";
  return "tracker";
}

export function AppGrid({
  apps,
  runs,
  drafts,
  edits,
  onOpen,
  onOpenDraft,
  limit,
}: {
  apps: AppSummary[];
  runs: Run[];
  drafts: DraftProject[];
  edits: ReadonlyMap<string, number>;
  onOpen: (route: string) => void;
  onOpenDraft?: (id: string) => void;
  limit?: number;
}) {
  const cards = [
    ...drafts.map((d) => ({
      key: "draft/" + d.id,
      title: d.title,
      at: d.updated,
      edited: true,
      status: "Draft",
      until: null,
      open: () => onOpenDraft?.(d.id),
    })),
    ...apps.map((a) => ({
      key: "app/" + a.id,
      title: a.title,
      at: edits.get(a.id) ?? a.createdAt,
      edited: edits.has(a.id),
      status: a.closedAt ? "Ended" : "Live",
      until: a,
      open: () => onOpen("app/" + a.id),
    })),
    ...runs.map((r) => ({
      key: r.id,
      title: r.manifest.title,
      at: r.createdAt,
      edited: false,
      status: r.status === "live" ? "Live" : "Ended",
      until: {
        createdAt: r.createdAt,
        closedAt: r.closedAt,
        deadline: r.manifest.deadline,
      },
      open: () => onOpen(r.id),
    })),
  ].sort(
    (a, b) =>
      b.at - a.at ||
      Number(a.status === "Ended") - Number(b.status === "Ended"),
  );

  return (
    <div className="app-grid">
      {cards
        .slice(0, limit)
        .map(({ key, title, at, edited, status, until, open }, i) => (
          <button
            key={key}
            className="app-card"
            onClick={open}
            style={{ animationDelay: Math.min(i, 5) * 32 + "ms" }}
          >
            <span className="app-art" aria-hidden="true">
              {title === "Auroral Basin: voxel world" ? (
                <img src={basin} alt="" />
              ) : (
                <TinyPreview kind={previewKind(title)} />
              )}
            </span>
            <span className="app-caption">
              <strong title={title}>{title}</strong>
              <span className="app-status" data-status={status}>
                {status}
              </span>
            </span>
            <small>
              {edited ? "Edited" : "Created"}{" "}
              <time
                dateTime={new Date(at).toISOString()}
                title={new Date(at).toLocaleString()}
              >
                {new Date(at).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </time>
            </small>
            {until ? (
              <UntilLine
                createdAt={until.createdAt}
                deadline={until.deadline}
                closedAt={until.closedAt}
              />
            ) : (
              <small>Only you can see this draft</small>
            )}
          </button>
        ))}
    </div>
  );
}
