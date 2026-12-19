import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Copy, ExternalLink, Square } from "lucide-react";
import { parseLocalInput } from "../time";
import { copyText } from "./files";
import { Fold, Popover } from "./Popover";
import { localTime } from "./PublishPanel";

// After publishing, and for every live app: the link first, then Copy and
// Open, then the rare things in closed sections, then Close app.
export function SharePanel({
  onClose,
  url,
  justPublished,
  autoCopied,
  linkNote,
  ends,
  deadline,
  onSaveEnds,
  embed,
  embedAuth,
  domain,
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
  deadline?: number;
  onSaveEnds?: (deadline: number) => Promise<void>;
  embed?: ReactNode;
  embedAuth?: ReactNode;
  domain?: ReactNode;
  access?: ReactNode;
  onCloseApp?: () => void;
}) {
  const copyButton = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(!!autoCopied);
  const [failed, setFailed] = useState(false);
  const [editingEnds, setEditingEnds] = useState(false);
  const [endsValue, setEndsValue] = useState("");
  const [endsBusy, setEndsBusy] = useState(false);
  const [endsError, setEndsError] = useState("");
  async function saveEnds() {
    if (!onSaveEnds || endsBusy) return;
    const next = parseLocalInput(endsValue);
    if (!Number.isFinite(next) || next <= Date.now()) {
      setEndsError("Choose an end time in the future.");
      return;
    }
    setEndsError("");
    setEndsBusy(true);
    try {
      await onSaveEnds(next);
      setEditingEnds(false);
    } catch (e) {
      setEndsError((e as Error).message || "Could not save the end time.");
    } finally {
      setEndsBusy(false);
    }
  }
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
              {copied ? "Copied" : "Copy"}
            </Button>
            <Button asChild variant="outline">
              <a href={url} target="_blank" rel="noreferrer">
                Open
                <ExternalLink size={14} />
              </a>
            </Button>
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
      <p className="ed-pub-note">
        {ends}
        {onSaveEnds && deadline !== undefined && !editingEnds && (
          <>
            {" "}
            <button
              type="button"
              className="u-link"
              onClick={() => {
                setEndsValue(localTime(deadline));
                setEndsError("");
                setEditingEnds(true);
              }}
            >
              Change end time
            </button>
          </>
        )}
      </p>
      {editingEnds && onSaveEnds && (
        <div className="ed-ends-edit">
          <label>
            <span>New end time</span>
            <Input
              type="datetime-local"
              value={endsValue}
              min={localTime(Date.now() + 60000)}
              onChange={(e) => setEndsValue(e.target.value)}
            />
          </label>
          {endsError && (
            <p className="ed-pub-error" role="alert">
              {endsError}
            </p>
          )}
          <div className="ed-ends-actions">
            <Button
              type="button"
              size="sm"
              disabled={endsBusy || !endsValue}
              onClick={() => void saveEnds()}
            >
              {endsBusy ? "Saving…" : "Save end time"}
            </Button>
            <button
              type="button"
              className="u-link"
              disabled={endsBusy}
              onClick={() => setEditingEnds(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <div className="ed-folds">
        {embed && <Fold title="Embed in a website">{embed}</Fold>}
        {embedAuth && (
          <Fold title="Embed with your users">{embedAuth}</Fold>
        )}
        {domain && <Fold title="Domain and sign-in">{domain}</Fold>}
        {access && (
          <Fold title="Who can open it" open={!url}>
            {access}
          </Fold>
        )}
      </div>
      {onCloseApp && (
        <div className="ed-pub-foot">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={onCloseApp}
          >
            <Square size={13} aria-hidden="true" />
            Close app
          </Button>
          <span>Stops the link and keeps the results.</span>
        </div>
      )}
    </Popover>
  );
}
