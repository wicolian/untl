import { Bookmark, KeyRound, Layers3 } from "lucide-react";
import { ApiError } from "./api";
import "./nexus.css";

export type LimitPath = "skills" | "template" | "keys";

const paths: Record<LimitPath, { label: string; icon: typeof Bookmark }> = {
  skills: { label: "Saved skills", icon: Bookmark },
  template: { label: "Templates", icon: Layers3 },
  keys: { label: "Model keys", icon: KeyRound },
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
