import { Component, type ReactNode } from "react";

const RELOAD_FLAG = "untl-update-reload";
let typedSeen = false;

export function trackTypedText() {
  const update = () => {
    typedSeen = hasTypedText();
  };
  document.addEventListener("input", update, true);
  document.addEventListener("change", update, true);
  document.addEventListener("keyup", update, true);
}

function wasTyped() {
  return typedSeen || hasTypedText();
}

function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function hasTypedText() {
  if (typeof document === "undefined") return false;
  for (const element of document.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement
  >("input, textarea")) {
    if (
      ["hidden", "checkbox", "radio", "submit", "button", "file"].includes(
        element.type,
      )
    )
      continue;
    if (element.value && element.value.trim()) return true;
  }
  for (const element of document.querySelectorAll<HTMLElement>(
    "[contenteditable='true'], [contenteditable='']",
  )) {
    if (element.textContent && element.textContent.trim()) return true;
  }
  return false;
}

// Called when Vite reports a missing lazy chunk after a deploy. Reload once on
// its own when no text is typed and this tab has not already tried, otherwise
// show a plain message with a Reload button.
export function recoverPreloadFailure() {
  if (isOffline()) {
    window.dispatchEvent(new CustomEvent("untl:update", { detail: "offline" }));
    return;
  }
  let alreadyReloaded = false;
  try {
    alreadyReloaded = sessionStorage.getItem(RELOAD_FLAG) === "1";
  } catch {
    alreadyReloaded = true;
  }
  if (!alreadyReloaded && !wasTyped()) {
    try {
      sessionStorage.setItem(RELOAD_FLAG, "1");
    } catch {
      // Storage unavailable; still reload once for this click.
    }
    window.location.reload();
    return;
  }
  window.dispatchEvent(new CustomEvent("untl:update", { detail: "ready" }));
}

export default class ScreenBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; message: string }
> {
  state = { failed: false, message: "" };

  private onUpdate = (event: Event) => {
    const kind = (event as CustomEvent).detail;
    this.setState({
      failed: true,
      message:
        kind === "offline"
          ? "You are offline. Try again."
          : "A new version of Untl is ready. Reload to continue.",
    });
  };

  componentDidMount() {
    window.addEventListener("untl:update", this.onUpdate);
  }

  componentWillUnmount() {
    window.removeEventListener("untl:update", this.onUpdate);
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    if (!this.state.message)
      this.setState({
        message: isOffline()
          ? "You are offline. Try again."
          : "A new version of Untl is ready. Reload to continue.",
      });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const message =
      this.state.message ||
      (isOffline()
        ? "You are offline. Try again."
        : "A new version of Untl is ready. Reload to continue.");
    return (
      <main className="zero">
        <p role="alert">{message}</p>
        <button className="u-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </main>
    );
  }
}
