import { api, ApiError } from "./api";

// Routes that other parts of Untl add (row rules, View-as, price impact,
// activity, CRM deals, the workspace job). A screen asks with `optional` and
// hides the control with a plain note when this server does not have the
// route yet, instead of showing an error for something the person did not do.
export type Optional<T> =
  | { state: "ok"; data: T }
  | { state: "missing" }
  | { state: "error"; message: string; status: number };

export async function optional<T>(path: string, body?: unknown): Promise<Optional<T>> {
  try {
    return { state: "ok", data: await api<T>(path, body) };
  } catch (e) {
    if (e instanceof ApiError) {
      // 404 and 405 come from a server without the route; 200 with no JSON is
      // the client page served for an unknown path.
      if (e.status === 404 || e.status === 405 || e.status === 200 || e.status === 501)
        return { state: "missing" };
      return { state: "error", message: e.message, status: e.status };
    }
    return { state: "error", message: "Could not load this.", status: 0 };
  }
}
