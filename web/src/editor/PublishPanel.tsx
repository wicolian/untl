import { useEffect, useRef, useState, type ReactNode } from "react";
import { Globe, UserCheck, Users } from "lucide-react";
import { outputLabel, type StepDef } from "../liveTypes";
import { Fold, Popover } from "./Popover";
import { parseLocalInput } from "../time";
import { PilotUpgradeLine } from "../keepRunning";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const HOUR = 3600000;
const presets = [
  { label: "1 day", ms: 24 * HOUR },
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

// Publish is one small popover: who can open it, until when, what it can do,
// then one Publish button. Rare options sit in closed sections below.
export function PublishPanel({
  onClose,
  title,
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
  canDo,
  onDetails,
  warning,
  hint,
  error,
  busy,
  primaryLabel,
  primaryDisabled,
  onPrimary,
  onPrivate,
  privateDisabled,
  share,
}: {
  onClose: () => void;
  title?: string;
  hosted: boolean;
  assigned: boolean;
  // Who the link opens for right now: anyone, workspace members or chosen people.
  share?: "anyone" | "workspace" | "assigned";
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
  canDo?: string;
  onDetails?: () => void;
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
  const who = share ?? (assigned ? "assigned" : "anyone");
  return (
    <Popover
      label={title ? `Publish ${title}` : "Publish"}
      onClose={onClose}
      focus={go}
    >
      <div className="ed-pub-who">
        {who === "assigned" ? (
          <UserCheck size={16} />
        ) : who === "workspace" ? (
          <Users size={16} />
        ) : (
          <Globe size={16} />
        )}
        <div>
          <strong>
            {who === "assigned"
              ? "Only the people you choose"
              : who === "workspace"
                ? "People in this workspace"
                : "Anyone with the link"}
          </strong>
          <p>
            {who === "assigned"
              ? "They sign in to open it."
              : who === "workspace"
                ? "Members of this workspace sign in to open it. Nobody outside the workspace can."
                : hosted
                  ? "The link is public. People can open it and save answers without signing in."
                  : "Works for people who can reach this server."}
          </p>
        </div>
      </div>
      {access && (
        <div className="ed-pub-access">
          <span className="ed-pub-label">Who can open it</span>
          {access}
        </div>
      )}
      <div className="ed-pub-row">
        <span id="ed-ends">Until</span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-labelledby="ed-ends"
          value={picking ? "pick" : (preset?.label ?? "")}
          onValueChange={(value) => {
            if (!value) return;
            if (value === "pick") return setPicking(true);
            const p = presets.find((x) => x.label === value);
            if (!p) return;
            setPicking(false);
            onDeadline(localTime(opened + p.ms));
          }}
        >
          {presets.map((p) => (
            <ToggleGroupItem key={p.label} value={p.label} className="px-3">
              {p.label}
            </ToggleGroupItem>
          ))}
          <ToggleGroupItem value="pick" className="px-3">
            Date…
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {picking && (
        <label className="ed-pub-time">
          Ends at
          <Input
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
      {(canDo || onDetails) && (
        <div className="ed-pub-row ed-pub-cando">
          <span>What it can do</span>
          <span className="ed-pub-cando-text">
            {canDo}
            {onDetails && (
              <button type="button" className="u-link" onClick={onDetails}>
                Details
              </button>
            )}
          </span>
        </div>
      )}
      {consent && who === "anyone" && (
        <label className="ed-pub-consent">
          <Checkbox
            checked={consent.checked}
            onCheckedChange={(value) => consent.onChange(value === true)}
            className="mt-0.5"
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
        <PilotUpgradeLine addingApp />
      </div>
      <div className="ed-pub-go">
        <Button
          ref={go}
          type="button"
          className="w-full"
          disabled={!!busy || primaryDisabled}
          onClick={onPrimary}
        >
          {busy || primaryLabel}
        </Button>
        {onPrivate && (
          <Button
            type="button"
            variant="link"
            disabled={!!busy || privateDisabled}
            onClick={onPrivate}
          >
            Try it privately first
          </Button>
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
      </div>
    </Popover>
  );
}
