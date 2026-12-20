import { Select } from "@/ui/Select";
import { describeChanges, type DraftVersion } from "./versions";
import type { Sketch } from "./v2types";

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

export function VersionPanel({
  versions,
  draft,
  viewing,
  disabled,
  onView,
  onKeep,
  onLatest,
}: {
  versions: DraftVersion[];
  draft: Sketch;
  viewing: number | null;
  disabled?: boolean;
  onView: (index: number | null) => void;
  onKeep: (index: number) => void;
  onLatest: () => void;
}) {
  const latest = versions.length - 1;
  const shown = viewing === null ? latest : Math.min(viewing, latest);
  const older = viewing !== null && viewing < latest ? viewing : latest - 1;
  if (older < 0) return null;
  const changes = describeChanges(versions[older].sketch, draft);
  const viewingOlder = shown < latest;
  return (
    <section className="studio-versions" aria-label="Draft versions">
      <div className="studio-versions-bar">
        <label>
          <span>Version</span>
          <Select
            aria-label="Draft version"
            value={shown}
            disabled={disabled}
            onValueChange={(nextValue) => {
              const index = Number(nextValue);
              onView(index === latest ? null : index);
            }}
          >
            {versions.map((version, index) => (
              <option key={version.id} value={index}>
                {`${index + 1} of ${versions.length} · ${version.label} · ${clock(version.at)}`}
              </option>
            ))}
          </Select>
        </label>
        {viewingOlder ? (
          <>
            <button
              type="button"
              className="studio-tool"
              disabled={disabled}
              onClick={() => onKeep(shown)}
            >
              Keep this version
            </button>
            <button
              type="button"
              className="studio-tool"
              disabled={disabled}
              onClick={onLatest}
            >
              Back to latest
            </button>
          </>
        ) : null}
      </div>
      {viewingOlder ? (
        <p className="studio-versions-note">
          You are viewing an older version. The latest version stays your draft
          unless you keep this one.
        </p>
      ) : null}
      <div className="studio-changes">
        <strong>
          What changed from version {older + 1} to version {latest + 1}
        </strong>
        <ul>
          {changes.map((change, index) => (
            <li key={index}>{change}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
