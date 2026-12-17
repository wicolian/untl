import { Bookmark, FileText, KeyRound, Layers3 } from "lucide-react";
import { ApiError } from "./api";
import "./nexus.css";

export type LimitPath = "skills" | "template" | "keys" | "report";

const paths: Record<LimitPath, { label: string; icon: typeof Bookmark }> = {
  skills: { label: "Saved skills", icon: Bookmark },
  template: { label: "Templates", icon: Layers3 },
  keys: { label: "Model keys", icon: KeyRound },
  report: { label: "Results report", icon: FileText },
};

export function nexusLimit(error: unknown) {
  if (
    error instanceof ApiError &&
    (error.code === "nexus_limit_workspace" ||
      error.code === "nexus_limit_account" ||
      error.code === "nexus_limit_day" ||
      error.code === "nexus_limit_local")
  )
    return { message: error.message };
  return null;
}

// Screens that only use the host Nexus Auto key should not tell the user to
// add a model key, even when the shared hosted limit message suggests it.
export function withoutKeyStep(message: string) {
  return message
    .replace(
      /\s*Start from a saved skill or template, or add your own model key\.?/i,
      "",
    )
    .trim();
}

export function NexusLimit({
  message,
  offer,
  onPath,
  close,
}: {
  message: string;
  offer: readonly LimitPath[];
  onPath: (path: LimitPath) => void;
  close?: () => void;
}) {
  return (
    <div className="nx-limit" role="status">
      <p>{message}</p>
      <div className="nx-limit-paths">
        {offer.map((path) => {
          const { label, icon: Icon } = paths[path];
          return (
            <button
              key={path}
              type="button"
              className="nx-path"
              onClick={() => onPath(path)}
            >
              <Icon size={14} />
              {label}
            </button>
          );
        })}
        {close && (
          <button type="button" className="nx-path" onClick={close}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
