import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { closeDialog, openDialog } from "../dialog";

export function Modal({
  busy,
  title,
  close,
  children,
}: {
  busy?: boolean;
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const d = ref.current!;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    openDialog(d);
    return () => {
      try {
        closeDialog(d);
      } catch {
        // The dialog may already be detached from the page.
      }
      const target = opener.current;
      window.setTimeout(() => {
        if (target && target !== document.body && target.isConnected)
          target.focus();
        else {
          const fallback = Array.from(
            document.querySelectorAll<HTMLElement>(
              ".ed-primary, .ed-title, .studio-head .u-primary, .studio-head .u-icon, main button",
            ),
          ).find((el) => el.getClientRects().length > 0);
          fallback?.focus();
        }
      }, 0);
    };
  }, []);
  return (
    <dialog
      className="u-dialog studio-modal"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <button
        type="button"
        aria-label="Close"
        disabled={busy}
        className="u-icon u-close"
        onClick={close}
      >
        <X size={18} />
      </button>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
