import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";

// A panel that opens under the top bar's primary button. Escape or a click
// outside closes it; focus goes to `focus` when it opens and back to the
// opener when it closes.
export function Popover({
  label,
  onClose,
  focus,
  children,
}: {
  label: string;
  onClose: () => void;
  focus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    window.requestAnimationFrame(() =>
      (focus?.current ?? box.current)?.focus(),
    );
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      onClose();
    };
    const away = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || box.current?.contains(target)) return;
      // Clicks in a dialog opened from the panel, or on the button that
      // toggles the panel, are not "outside".
      if (target.closest("dialog, .ed-publish")) return;
      onClose();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", away);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", away);
      if (opener?.isConnected) window.setTimeout(() => opener.focus(), 0);
    };
    // Bind once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      className="ed-pop"
      role="dialog"
      aria-label={label}
      ref={box}
      tabIndex={-1}
    >
      <div className="ed-pop-head">
        <h2>{label}</h2>
        <button
          type="button"
          className="ed-icon"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
      {children}
    </div>
  );
}

export function Fold({
  title,
  note,
  children,
  open,
}: {
  title: string;
  note?: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="ed-fold" open={open}>
      <summary>
        <span>{title}</span>
        {note && <small>{note}</small>}
      </summary>
      <div className="ed-fold-body">{children}</div>
    </details>
  );
}
