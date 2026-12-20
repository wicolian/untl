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

// A quiet notice over the page, not a replacement for it. A deploy that lands
// while someone is working never blanks what they have on screen.
function ReloadToast({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div className="untl-toast" role="status" aria-live="polite">
      <span>{message}</span>
      <button
        type="button"
        className="u-primary"
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
      <button
        type="button"
        className="u-icon"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        Close
      </button>
    </div>
  );
}

export default class ScreenBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; message: string; notice: string }
> {
  state = { failed: false, message: "", notice: "" };

  private onUpdate = (event: Event) => {
    const kind = (event as CustomEvent).detail;
    // Keep the page mounted. Only say that a reload is available.
    this.setState({
      notice:
        kind === "offline"
          ? "You are offline. Reload when you are back."
          : "New version, reload when ready",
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

  componentDidCatch(error: unknown) {
    const chunk =
      error instanceof Error &&
      /dynamically imported module|Importing a module script failed|Loading chunk|Failed to fetch/i.test(
        error.message,
      );
    if (!this.state.message)
      this.setState({
        message: isOffline()
          ? "You are offline. Reload when you are back."
          : chunk
            ? "New version, reload when ready"
            : "This page hit an error. Reload to continue.",
      });
  }

  render() {
    if (!this.state.failed) {
      return (
        <>
          {this.props.children}
          {this.state.notice && (
            <ReloadToast
              message={this.state.notice}
              onDismiss={() => this.setState({ notice: "" })}
            />
          )}
        </>
      );
    }
    const message =
      this.state.message ||
      (isOffline()
        ? "You are offline. Reload when you are back."
        : "This page hit an error. Reload to continue.");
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
