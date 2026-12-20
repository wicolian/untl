import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Copy, ExternalLink } from "lucide-react";
import { copyText } from "./files";
import { Popover } from "./Popover";

// After publishing, and for every live app: the link first, then Copy link,
// who can open it, Access settings (the full sheet) and Open.
export function SharePanel({
  onClose,
  title,
  url,
  justPublished,
  autoCopied,
  linkNote,
  ends,
  ownerLine,
  onOpenAccess,
  access,
}: {
  onClose: () => void;
  title?: string;
  // Missing for apps only chosen people can open.
  url?: string;
  justPublished?: boolean;
  autoCopied?: boolean;
  linkNote: string;
  ends: string;
  ownerLine?: string;
  onOpenAccess?: () => void;
  access?: ReactNode;
}) {
  const copyButton = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(!!autoCopied);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2400);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <Popover
      label={justPublished ? "Published" : "Share"}
      onClose={onClose}
      focus={copyButton}
    >
      {justPublished && (
        <p className="ed-pub-live" role="status">
          <span className="ed-live-dot" aria-hidden="true" />
          Live{title ? "  " + title : ""}
        </p>
      )}
      {url ? (
        <>
          <div className="ed-link">
            <Input
              readOnly
              aria-label="App link"
              value={url}
              className="font-mono text-[13px]"
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button
              ref={copyButton}
              type="button"
              onClick={async () => {
                const ok = await copyText(url);
                setFailed(!ok);
                setCopied(ok);
              }}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
          {failed && (
            <p className="ed-pub-error" role="alert">
              Could not copy. Select the link and copy it yourself.
            </p>
          )}
          <p className="ed-pub-note">
            {justPublished || autoCopied ? "Link copied. " : ""}
            {linkNote} {ends}
          </p>
        </>
      ) : (
        <p className="ed-pub-note">
          {linkNote} {ends}
        </p>
      )}
      {ownerLine && <p className="ed-pub-note">{ownerLine}</p>}
      {access && (
        <div className="ed-share-access">
          <span className="ed-share-label">Who can open it</span>
          {access}
        </div>
      )}
      <div className="ed-share-foot">
        {onOpenAccess && (
          <button type="button" className="u-link" onClick={onOpenAccess}>
            Access settings
          </button>
        )}
        {url && (
          <a className="u-link" href={url} target="_blank" rel="noreferrer">
            Open
            <ExternalLink size={13} aria-hidden="true" />
          </a>
        )}
      </div>
    </Popover>
  );
}
