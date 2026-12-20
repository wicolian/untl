import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy, Palette, WrapText } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { copyText } from "../clipboard";

function Tool({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent className="z-[90]" side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function CodeTools({
  text,
  wrap,
  onWrap,
  themeOpen,
  onTheme,
}: {
  text: string;
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
  themeOpen?: boolean;
  onTheme?: () => void;
}) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  return (
    <div className="code-actions">
      <TooltipProvider delayDuration={250}>
        <Tool label="Wrap lines" pressed={wrap} onClick={() => onWrap(!wrap)}>
          <WrapText size={16} />
        </Tool>
        <Tool
          label="Copy code"
          onClick={async () => {
            setStatus((await copyText(text)) ? "Copied" : "Copy failed");
          }}
        >
          {status === "Copied" ? <Check size={16} /> : <Copy size={16} />}
        </Tool>
        {onTheme && (
          <Tool label="Theme" pressed={themeOpen} onClick={onTheme}>
            <Palette size={16} />
          </Tool>
        )}
      </TooltipProvider>
      <span className={status ? "code-copy-result" : "sr-only"} role="status">
        {status}
      </span>
    </div>
  );
}

export function CodeStatus({
  language,
  dirty,
  notice,
  children,
}: {
  language: string;
  dirty: boolean;
  notice?: string;
  children: ReactNode;
}) {
  return (
    <div className="code-status">
      <span>UTF-8</span>
      <span>{language}</span>
      <span
        className={dirty ? "is-dirty" : "is-saved"}
        role="status"
        title={(!dirty && notice) || undefined}
      >
        {!dirty && <Check size={13} aria-hidden="true" />}
        <span>
          {dirty ? "Unsaved changes" : notice || "No unsaved changes"}
        </span>
      </span>
      {children}
    </div>
  );
}
