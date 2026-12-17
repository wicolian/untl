import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, ExternalLink, Square } from "lucide-react";
import { copyText } from "./files";
import { Fold, Popover } from "./Popover";

// After publishing, and for every live app: the link first, then Copy and
// Open, then the rare things in closed sections, then Close app.
export function SharePanel({
  onClose,
  url,
  justPublished,
  autoCopied,
  linkNote,
  ends,
  embed,
  access,
  onCloseApp,
}: {
  onClose: () => void;
  // Missing for apps only chosen people can open.
  url?: string;
  justPublished?: boolean;
  autoCopied?: boolean;
  linkNote: string;
  ends: string;
  embed?: ReactNode;
  access?: ReactNode;
  onCloseApp?: () => void;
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
        <p className="ed-pub-done" role="status">
          <Check size={15} aria-hidden="true" />
          {autoCopied ? "Your app is live. Link copied." : "Your app is live."}
        </p>
      )}
      {url ? (
        <>
          <div className="ed-link">
            <input
              readOnly
              aria-label="App link"
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              ref={copyButton}
              type="button"
              className="u-primary"
              onClick={async () => {
                const ok = await copyText(url);
                setFailed(!ok);
                setCopied(ok);
              }}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? "Copied" : "Copy"}
            </button>
            <a
              className="studio-tool"
              href={url}
              target="_blank"
              rel="noreferrer"
            >
              Open
              <ExternalLink size={14} />
            </a>
          </div>
          {failed && (
            <p className="ed-pub-error" role="alert">
              Could not copy. Select the link and copy it yourself.
            </p>
          )}
          <p className="ed-pub-note">{linkNote}</p>
        </>
      ) : (
        <p className="ed-pub-note">{linkNote}</p>
      )}
      <p className="ed-pub-note">{ends}</p>
      <div className="ed-folds">
        {embed && <Fold title="Embed in a website">{embed}</Fold>}
        {access && (
          <Fold title="Who can open it" open={!url}>
            {access}
          </Fold>
        )}
      </div>
      {onCloseApp && (
        <div className="ed-pub-foot">
          <button type="button" className="ed-danger" onClick={onCloseApp}>
            <Square size={13} aria-hidden="true" />
            Close app
          </button>
          <span>Stops the link and keeps the results.</span>
        </div>
      )}
    </Popover>
  );
}
