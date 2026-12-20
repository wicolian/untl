import { useEffect, useState } from "react";
import { Check, Copy, WrapText } from "lucide-react";
import { copyText } from "../clipboard";

export function CodeTools({
  text,
  wrap,
  onWrap,
}: {
  text: string;
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
}) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  return (
    <div className="code-actions">
      <button
        type="button"
        aria-pressed={wrap}
        title="Wrap lines"
        onClick={() => onWrap(!wrap)}
      >
        <WrapText size={15} /> Wrap
      </button>
      <button
        type="button"
        aria-live="polite"
        onClick={async () => {
          setStatus((await copyText(text)) ? "Copied" : "Copy failed");
        }}
      >
        {status === "Copied" ? <Check size={15} /> : <Copy size={15} />}
        {status || "Copy"}
      </button>
    </div>
  );
}
