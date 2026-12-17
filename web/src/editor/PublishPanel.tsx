import { useEffect, useRef, useState, type ReactNode } from "react";
import { Globe, Lock } from "lucide-react";
import { outputLabel, type StepDef } from "../liveTypes";
import { Fold, Popover } from "./Popover";
import { parseLocalInput } from "../time";

const HOUR = 3600000;
const presets = [
  { label: "1 day", ms: 24 * HOUR },
  { label: "3 days", ms: 72 * HOUR },
  { label: "1 week", ms: 168 * HOUR },
];

export const localTime = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);

export const endsLine = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

// Publish opens ready to go: anyone with the link, ends in a day. Rare
// choices sit in closed sections below the button.
export function PublishPanel({
  onClose,
  hosted,
  assigned,
  deadline,
  onDeadline,
  consent,
  dataLine,
  note,
  steps,
  aiLimit,
  onAiLimit,
  demo,
  chat,
  chatOn,
  sites,
  sitesCount,
  access,
  accessOpen,
  warning,
  hint,
  error,
  busy,
  primaryLabel,
  primaryDisabled,
  onPrimary,
  onPrivate,
  privateDisabled,
}: {
  onClose: () => void;
  hosted: boolean;
  assigned: boolean;
  deadline: string;
  onDeadline: (value: string) => void;
  consent?: { checked: boolean; onChange: (value: boolean) => void };
  dataLine?: string;
  note?: string;
  steps?: StepDef[];
  aiLimit: number;
  onAiLimit: (n: number) => void;
  demo: boolean;
  chat?: ReactNode;
  chatOn?: boolean;
  sites?: ReactNode;
  sitesCount?: number;
  access?: ReactNode;
  accessOpen?: boolean;
  warning?: ReactNode;
  // Why Publish is not ready yet, when the reason sits in a closed section.
  hint?: string;
  error?: ReactNode;
  busy: string;
  primaryLabel: string;
  primaryDisabled: boolean;
  onPrimary: () => void;
  onPrivate?: () => void;
  privateDisabled?: boolean;
}) {
  const go = useRef<HTMLButtonElement>(null);
  const said = useRef<HTMLDivElement>(null);
  // A refusal must be seen without scrolling, even with a long section open.
  useEffect(() => {
    if (error || warning) said.current?.scrollIntoView({ block: "nearest" });
  }, [error, warning]);
  const at = parseLocalInput(deadline);
  const [opened] = useState(() => Date.now());
  const preset = presets.find((p) => Math.abs(at - opened - p.ms) < 5 * 60000);
  const [picking, setPicking] = useState(!preset);
  return (
    <Popover label="Publish" onClose={onClose} focus={go}>
      <div className="ed-pub-who">
        {assigned ? <Lock size={16} /> : <Globe size={16} />}
        <div>
          <strong>
            {assigned ? "Only the people you choose" : "Anyone with the link"}
          </strong>
          <p>
            {assigned
              ? "They sign in to open it."
              : hosted
                ? "The link is public. People can open it and save answers without signing in."
                : "Works for people who can reach this server."}
          </p>
        </div>
      </div>
      <div className="ed-pub-row">
        <span id="ed-ends">Ends in</span>
        <div className="ed-seg" role="group" aria-labelledby="ed-ends">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              aria-pressed={!picking && preset === p}
              onClick={() => {
                setPicking(false);
                onDeadline(localTime(opened + p.ms));
              }}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={picking}
            onClick={() => setPicking(true)}
          >
            Pick a time
          </button>
        </div>
      </div>
      {picking && (
        <label className="ed-pub-time">
          Ends at
          <input
            type="datetime-local"
            value={deadline}
            onChange={(e) => onDeadline(e.target.value)}
          />
        </label>
      )}
      {!(at > Date.now()) && (
        <p className="ed-pub-error" role="alert">
          Pick an end time in the future.
        </p>
      )}
      {consent && (
        <label className="ed-pub-consent">
          <input
            type="checkbox"
            checked={consent.checked}
            onChange={(e) => consent.onChange(e.target.checked)}
          />
          <span>
            Anyone with the link can see the attached data
            {dataLine ? ` (${dataLine})` : ""}. I approve.
          </span>
        </label>
      )}
      <div ref={said} className="ed-pub-said">
        {warning}
        {hint && primaryDisabled && <p className="ed-pub-hint">{hint}</p>}
        {error}
      </div>
      <div className="ed-pub-go">
        <button
          ref={go}
          type="button"
          className="u-primary"
          disabled={!!busy || primaryDisabled}
          onClick={onPrimary}
        >
          {busy || primaryLabel}
        </button>
        {onPrivate && (
          <button
            type="button"
            className="u-link"
            disabled={!!busy || privateDisabled}
            onClick={onPrivate}
          >
            Try it privately first
          </button>
        )}
      </div>
      <p className="ed-pub-note">
        {at > 0 ? `Ends ${endsLine(at)}. ` : ""}Results stay here after it ends.
        {note ? " " + note : ""}
      </p>
      <div className="ed-folds">
        {steps && steps.length > 0 && (
          <Fold title={`AI steps (${steps.length})`} note={demo ? "60 calls" : `${aiLimit.toLocaleString()} calls`}>
            <ul className="ed-steps">
              {steps.map((step) => (
                <li key={step.name}>
                  <strong>{step.label || step.name}</strong>
                  <span>
                    {step.kind === "all"
                      ? "All records"
                      : step.auto
                        ? "Runs on each new record"
                        : "One record at a time"}
                  </span>
                  <small>
                    Reads {step.input.join(", ")}. Returns{" "}
                    {Object.entries(step.output)
                      .map(([key, type]) => key + " (" + outputLabel(type) + ")")
                      .join(", ")}
                    .
                  </small>
                </li>
              ))}
            </ul>
            {demo ? (
              <p className="studio-note">AI limit: 60 calls on this demo workspace.</p>
            ) : (
              <div className="ed-pub-row">
                <span id="ed-ai-limit">AI calls allowed</span>
                <div className="ed-seg" role="group" aria-labelledby="ed-ai-limit">
                  {[50, 200, 1000].map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={aiLimit === n}
                      onClick={() => onAiLimit(n)}
                    >
                      {n.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="studio-note">
              Guests run these steps by name only. Publishing approves them.
            </p>
          </Fold>
        )}
        {chat && (
          <Fold title="Chat for guests" note={chatOn ? "On" : "Off"}>
            {chat}
          </Fold>
        )}
        {sites && (
          <Fold
            title="Allowed websites"
            note={sitesCount ? String(sitesCount) : "None"}
          >
            {sites}
          </Fold>
        )}
        {access && (
          <Fold
            title="Who can open it"
            note={assigned ? "Chosen people" : "Anyone with the link"}
            open={accessOpen}
          >
            {access}
          </Fold>
        )}
      </div>
    </Popover>
  );
}
