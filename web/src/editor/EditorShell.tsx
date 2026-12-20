import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Activity,
  ArrowLeft,
  Code2,
  Columns2,  ExternalLink,
  Eye,
  Flag,
  History,
  MessageSquare,
  Monitor,
  RefreshCw,
  Rows3,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { Theme } from "../Account";
import { parseLocalInput } from "../time";
import { localTime } from "./PublishPanel";
import "./editor.css";
import "./contract.css";

export type ViewTab = "preview" | "split" | "records" | "code" | "history" | "activity" | "outcome";
export const isCodeTab = (tab: ViewTab) => tab === "code" || tab === "split";
export type Device = "desktop" | "phone";
export type StateTone = "draft" | "live" | "closed" | "busy";

const tabIcons = {
  preview: Eye,
  split: Columns2,
  records: Rows3,
  code: Code2,
  history: History,
  activity: Activity,
  outcome: Flag,
};
const tabNames = {
  preview: "Preview",
  split: "Split",
  records: "Records",
  code: "Code",
  history: "History",
  activity: "Activity",
  outcome: "Outcome",
};
const DAY = 86_400_000;

// The full-window editor used for a new draft and for a running app: one top
// bar, the conversation on the left, the app on the right. Same layout in
// every state. On a phone the view switch sits beside Chat at the bottom.
export function EditorShell({
  label,
  back,
  backLabel,
  backDisabled,
  title,
  titleRef,
  onTitle,
  onTitleDone,
  titleReadOnly,
  state,
  tone,
  tabs,
  tab,
  onTab,
  device,
  onDevice,
  openHref,
  onReload,
  previewData,
  primary,
  more,
  chat,
  chatEnabled = true,
  banner,
  showApp,
  initialPane = "chat",
  contract,
  contractRequest,
  plan,
  onSaveEnds,
  onCloseApp,
  untilExtra,
  children,
}: {
  label: string;
  back: () => void;
  backLabel: string;
  backDisabled?: boolean;
  title: string;
  titleRef?: RefObject<HTMLInputElement | null>;
  onTitle?: (value: string) => void;
  onTitleDone?: () => void;
  titleReadOnly?: boolean;
  state: string;
  tone: StateTone;
  tabs: { id: ViewTab; count?: number }[];
  tab: ViewTab;
  onTab: (tab: ViewTab) => void;
  device: Device;
  onDevice: (device: Device) => void;
  openHref?: string;
  onReload?: () => void;
  previewData?: { saved: boolean; reset: () => Promise<void> };
  primary: ReactNode;
  more: ReactNode;
  chat: ReactNode;
  chatEnabled?: boolean;
  banner?: ReactNode;
  // Changes each time the app should come to the front on a phone.
  showApp?: number;
  initialPane?: "chat" | "app";
  // The Contract panel on the right: what the app may do, in plain words.
  contract?: ReactNode;
  // Bump to open the Contract panel from elsewhere (Publish popover Details).
  contractRequest?: number;
  // While a plan is on the stage: one label instead of the view tabs.
  plan?: boolean;
  // Live apps: the state pill opens the Until popover.
  onSaveEnds?: (deadline: number) => Promise<void>;
  // Shown in the Until popover: the keep-it-running prompt near the end.
  untilExtra?: ReactNode;
  onCloseApp?: () => void;
  children: ReactNode;
}) {
  const resetDialog = useRef<HTMLDialogElement>(null);
  const [chatChoice, setChatChoice] = useState<boolean>();
  const chatOpen = chatChoice ?? chatEnabled;
  // The Contract panel is closed by default in every state; it opens from the
  // shield button, or from Details in the Publish popover.
  const [contractOpen, setContractOpen] = useState(false);
  // Match the mobile layout in editor.css. Mount only the visible tab list.
  const [compact] = useState(() => window.matchMedia("(max-width: 760px)"));
  const [phone, setPhone] = useState(compact.matches);
  useEffect(() => {
    const update = () => setPhone(compact.matches);
    compact.addEventListener("change", update);
    return () => compact.removeEventListener("change", update);
  }, [compact]);
  const [pane, setPane] = useState<"chat" | "app">(initialPane);
  const [untilOpen, setUntilOpen] = useState(false);
  const [endsValue, setEndsValue] = useState("");
  const [endsBusy, setEndsBusy] = useState(false);
  const [endsError, setEndsError] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setPane("app");
  }, [showApp]);
  useEffect(() => {
    if (contractRequest) setContractOpen(true);
  }, [contractRequest]);
  useEffect(() => {
    // The editor covers the page; keep the page behind it from scrolling.
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      html.style.overflow = before;
    };
  }, []);
  async function saveEnds(next: number) {
    if (!onSaveEnds || endsBusy) return;
    if (!Number.isFinite(next) || next <= Date.now()) {
      setEndsError("Choose an end time in the future.");
      return;
    }
    setEndsError("");
    setEndsBusy(true);
    try {
      await onSaveEnds(next);
      setUntilOpen(false);
    } catch (e) {
      setEndsError((e as Error).message || "Could not save the end time.");
    } finally {
      setEndsBusy(false);
    }
  }
  // Split and Code share a mounted editor. Arrow keys move across both groups.
  const viewTab = (t: (typeof tabs)[number], quiet: boolean) => {
    const Icon = tabIcons[t.id];
    const selected = tab === t.id;
    return (
      <button
        key={t.id}
        type="button"
        role="tab"
        aria-selected={selected && (!phone || pane === "app")}
        tabIndex={selected ? 0 : -1}
        className={"ed-tab" + (quiet ? " is-quiet" : "")}
        aria-label={t.count === undefined ? tabNames[t.id] : tabNames[t.id] + " " + t.count.toLocaleString()}
        title={tabNames[t.id]}
        onClick={() => {
          if (phone) setPane("app");
          if (!selected || t.id === "preview") onTab(t.id);
        }}
      >
        <Icon size={15} aria-hidden="true" />
        <span className="ed-tab-name">{tabNames[t.id]}</span>
        {t.count !== undefined && (
          <span className="ed-count">{t.count.toLocaleString()}</span>
        )}
      </button>
    );
  };
  const primaryView = (t: (typeof tabs)[number]) =>
    t.id === "preview" || isCodeTab(t.id) || t.id === "outcome";
  const tabList = () => (
    <div
      className="ed-tabs"
      role="tablist"
      aria-label="View"
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        const list = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        );
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        if (at < 0) return;
        e.preventDefault();
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? list.length - 1
              : (at + (e.key === "ArrowRight" ? 1 : -1) + list.length) % list.length;
        list[next]?.focus();
        list[next]?.click();
      }}
    >
      <div className="ed-views" role="presentation">
        {tabs.filter(primaryView).map((t) => viewTab(t, false))}
      </div>
      {tabs.filter((t) => !primaryView(t)).map((t) => viewTab(t, true))}
    </div>
  );
  const canUntil = !!(onSaveEnds || onCloseApp) && tone === "live";
  const untilPopover = untilOpen && canUntil && (
    <div className="ed-until-pop" role="dialog" aria-label="Until when">
      <h2>Until when</h2>
      {untilExtra}
      {onSaveEnds ? (
        <>
          <div className="ed-until-presets">
            {[
              { label: "+1 day", ms: DAY },
              { label: "+1 week", ms: 7 * DAY },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                className="ed-until-btn"
                disabled={endsBusy}
                onClick={() => void saveEnds(Date.now() + p.ms)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <form
            className="ed-until-date"
            onSubmit={(e) => {
              e.preventDefault();
              void saveEnds(parseLocalInput(endsValue));
            }}
          >
            <label>
              <span>At a date</span>
              <input
                type="datetime-local"
                value={endsValue}
                min={localTime(Date.now() + 60_000)}
                onChange={(e) => setEndsValue(e.target.value)}
              />
            </label>
            <button type="submit" className="ed-until-btn" disabled={endsBusy || !endsValue}>
              Save
            </button>
          </form>
        </>
      ) : (
        <p className="ed-until-note">
          The end of an app for chosen people cannot change here. You can close it early.
        </p>
      )}
      {endsError && (
        <p className="ed-pub-error" role="alert">
          {endsError}
        </p>
      )}
      {onCloseApp && (
        <button
          type="button"
          className="ed-until-close"
          onClick={() => {
            setUntilOpen(false);
            onCloseApp();
          }}
        >
          End now
        </button>
      )}
    </div>
  );
  return (
    <section
      className={
        "ed" +
        (chatOpen ? "" : " is-chat-hidden") +
        (pane === "app" ? " is-pane-app" : " is-pane-chat")
      }
      aria-label={label}
    >
      <header className="ed-top">
        <div className="ed-left">
          <button
            type="button"
            className="ed-icon"
            onClick={back}
            disabled={backDisabled}
            aria-label={backLabel}
            title={backLabel}
          >
            <ArrowLeft size={18} />
          </button>
          <input
            ref={titleRef}
            className="ed-title"
            aria-label="App name"
            title={titleReadOnly ? title : "Rename"}
            maxLength={100}
            placeholder="App name"
            value={title}
            readOnly={titleReadOnly || !onTitle}
            size={Math.max(6, Math.min(28, title.length + 1))}
            onChange={(e) => onTitle?.(e.target.value)}
            onBlur={() => onTitleDone?.()}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
          {canUntil ? (
            <div className="ed-until-wrap">
              <button
                type="button"
                className={"ed-state is-" + tone}
                aria-expanded={untilOpen}
                aria-haspopup="dialog"
                title="Change when the app ends"
                onClick={() => {
                  setEndsValue(localTime(Date.now() + 7 * DAY));
                  setEndsError("");
                  setUntilOpen((v) => !v);
                }}
              >
                {state}
              </button>
              {untilPopover}
            </div>
          ) : (
            <span className={"ed-state is-" + tone}>{state}</span>
          )}
        </div>
        <div className="ed-mid">
          {plan ? (
            <span className="ed-plan-label">Plan</span>
          ) : (
            !phone && tabs.length > 0 && tabList()
          )}
        </div>
        <div className="ed-right">
          <Theme className="ed-icon" />
          <button
            type="button"
            className="ed-icon ed-chat-toggle"
            aria-expanded={chatOpen}
            aria-label={chatOpen ? "Hide chat" : "Show chat"}
            title={chatOpen ? "Hide chat" : "Show chat"}
            onClick={() => setChatChoice(!chatOpen)}
          >
            <MessageSquare size={17} aria-hidden="true" />
          </button>
          {contract && (
            <button
              type="button"
              className="ed-icon ed-contract-toggle"
              aria-pressed={contractOpen}
              aria-label="What this app can do"
              title="What this app can do"
              onClick={() => setContractOpen((v) => !v)}
            >
              <ShieldCheck size={17} />
            </button>
          )}
          {more}
          {primary}
        </div>
      </header>
      <div
        className={
          "ed-body" +
          (contract ? " has-contract" : "") +
          (contract && !contractOpen ? " is-contract-hidden" : "")
        }
      >
        <aside className="ed-chat" aria-label="Chat">
          {chat}
        </aside>
        <div className="ed-main">
          {banner}
          {tab === "preview" && !plan && (onReload || openHref) && (
            <div className={"ed-stage-tools" + (previewData ? " ed-preview-tools" : "")}>
              {previewData && (
                <span className="ed-preview-note" role="status">
                  {previewData.saved
                    ? "Preview rows are saved in this browser only. Publish to share them."
                    : "Preview rows are temporary. Reloading clears them."}
                </span>
              )}
              <div className="ed-device" role="group" aria-label="Preview width">
                <button
                  type="button"
                  className="ed-icon"
                  aria-pressed={device === "desktop"}
                  aria-label="Desktop width"
                  title="Desktop width"
                  onClick={() => onDevice("desktop")}
                >
                  <Monitor size={15} />
                </button>
                <button
                  type="button"
                  className="ed-icon"
                  aria-pressed={device === "phone"}
                  aria-label="Phone width"
                  title="Phone width"
                  onClick={() => onDevice("phone")}
                >
                  <Smartphone size={15} />
                </button>
              </div>
              {onReload && (
                <button
                  type="button"
                  className="ed-icon"
                  aria-label="Reload the preview"
                  title="Reload the preview"
                  onClick={onReload}
                >
                  <RefreshCw size={15} />
                </button>
              )}
              {previewData && (
                <>
                  <button type="button" className="ed-preview-reset"
                    onClick={() => resetDialog.current?.showModal()}>
                    Reset preview data
                  </button>
                  <dialog ref={resetDialog} className="ed-reset-dialog"
                    aria-labelledby="ed-reset-title" aria-describedby="ed-reset-detail">
                    <h2 id="ed-reset-title">Reset preview data?</h2>
                    <p id="ed-reset-detail">This clears your changes to the preview rows for this version in this browser. Published records stay unchanged.</p>
                    <form method="dialog">
                      <button type="submit">Cancel</button>
                      <button type="submit" className="ed-reset-confirm"
                        onClick={() => void previewData.reset()}>Reset preview data</button>
                    </form>
                  </dialog>
                </>
              )}
              {openHref && (
                <a
                  className="ed-icon"
                  href={openHref}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Open in a new tab"
                  title="Open in a new tab"
                >
                  <ExternalLink size={15} />
                </a>
              )}
            </div>
          )}
          <div
            className={
              "ed-stage is-" + tab + (tab === "preview" ? " is-" + device : "")
            }
          >
            {children}
          </div>
        </div>
        {contract && (
          <aside className="ed-contract" aria-label="Contract">
            {contract}
          </aside>
        )}
      </div>
      <nav className="ed-panes" aria-label="Show">
        <button
          type="button"
          aria-pressed={pane === "chat"}
          onClick={() => setPane("chat")}
        >
          <MessageSquare size={16} aria-hidden="true" />
          Chat
        </button>
        {phone && tabs.length > 0 && !plan ? tabList() : (
          <button
            type="button"
            aria-pressed={pane === "app"}
            onClick={() => setPane("app")}
          >
            <Eye size={16} aria-hidden="true" />
            App
          </button>
        )}
      </nav>
    </section>
  );
}
