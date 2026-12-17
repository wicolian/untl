import { ApiError } from "./api";

export type BuildStage = "sending" | "waiting" | "checking";

// POST JSON with real request stages and cancellation. The upload load event
// marks the moment the server has the whole request; the response load event
// marks the moment its reply arrived.
export function postBuild<T>(
  path: string,
  body: unknown,
  controller: AbortController,
  onStage: (stage: BuildStage) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (controller.signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.upload.onload = () => {
      if (!controller.signal.aborted) onStage("waiting");
    };
    xhr.onload = () => {
      if (controller.signal.aborted) return;
      onStage("checking");
      let payload: {
        error?: string;
        code?: string;
      } | null = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        payload = null;
      }
      if (!xhr.status || xhr.status < 200 || xhr.status >= 300 || !payload) {
        reject(
          new ApiError(
            payload?.error || "Could not load this page. Please try again.",
            xhr.status,
            typeof payload?.code === "string" ? payload.code : "",
          ),
        );
        return;
      }
      resolve(payload as T);
    };
    xhr.onerror = () => {
      if (!controller.signal.aborted)
        reject(
          new ApiError(
            "Connection lost. Check your network and try again.",
            0,
          ),
        );
    };
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    controller.signal.addEventListener(
      "abort",
      () => {
        try {
          xhr.abort();
        } catch {
          // The request may already be finished or detached.
        }
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
    xhr.send(JSON.stringify(body));
  });
}
