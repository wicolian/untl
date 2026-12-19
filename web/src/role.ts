import { useSyncExternalStore } from "react";

// The signed-in person's role in the workspace they act on. The server
// enforces it on every request; the UI uses it only to hide or disable
// actions a viewer cannot take, so nobody meets a refusal by surprise.
export type Role = "owner" | "builder" | "viewer";

let current: Role = "owner";
const listeners = new Set<() => void>();

export function setRole(next: unknown) {
  const role: Role = next === "viewer" || next === "builder" ? next : "owner";
  if (role === current) return;
  current = role;
  listeners.forEach((f) => f());
}

export function useRole(): Role {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => current,
  );
}

export const VIEWER_NOTE = "You can view this workspace. Ask an owner for the builder role to make changes.";
