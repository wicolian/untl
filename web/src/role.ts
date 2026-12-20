import { useSyncExternalStore } from "react";

// The signed-in person's role in the workspace they act on. The server
// enforces it on every request; the UI uses it only to hide or disable
// actions a viewer cannot take, so nobody meets a refusal by surprise.
export type Role = "owner" | "builder" | "viewer";

let current: Role = "owner";
const listeners = new Set<() => void>();

export type Workspace = { id: number | string; name: string; shared: boolean };
let place: Workspace | undefined;

export function setRole(next: unknown, workspace?: Workspace) {
  const role: Role = next === "viewer" || next === "builder" ? next : "owner";
  if (role === current && workspace?.id === place?.id && workspace?.name === place?.name) return;
  current = role;
  place = workspace;
  listeners.forEach((f) => f());
}

/** "Personal workspace", or whose workspace a member is working in. */
export function useWorkspaceLabel(): string {
  const w = useSyncExternalStore(subscribe, () => place);
  return w?.shared ? `${w.name}'s workspace` : "Personal workspace";
}

function subscribe(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

export function useWorkspaceId() {
  return useSyncExternalStore(subscribe, () => place?.id);
}

export function useRole(): Role {
  return useSyncExternalStore(subscribe, () => current);
}

export const VIEWER_NOTE = "You can view this workspace. Ask an owner for the builder role to make changes.";
