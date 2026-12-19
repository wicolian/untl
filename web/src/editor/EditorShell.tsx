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
  Flag,
  Code2,
  ExternalLink,
  Eye,
  History,
  MessageSquare,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Rows3,
  Smartphone,
} from "lucide-react";
import "./editor.css";
import "./contract.css";

export type ViewTab = "preview" | "records" | "code" | "history" | "activity" | "outcome";
export type Device = "desktop" | "phone";
export type StateTone = "draft" | "live" | "closed" | "busy";

const tabIcons = {
  preview: Eye,
  records: Rows3,
  code: Code2,
  history: History,
  activity: Activity,
  outcome: Flag,
};
const tabNames = {
  preview: "Preview",
  records: "Records",
  code: "Code",
  history: "History",
  activity: "Activity",
  outcome: "Outcome",
};

// The full-window editor used for a new draft and for a running app: one top
// bar, the conversation on the left, the app on the right. On a phone the
// conversation and the app are two tabs at the bottom.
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
  primary,
  more,
  chat,
  banner,
  showApp,
  initialPane = "chat",
  contract,
  until,
  overview,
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
  primary: ReactNode;
  more: ReactNode;
  chat: ReactNode;
  banner?: ReactNode;
  // Changes each time the app should come to the front on a phone.
  showApp?: number;
  initialPane?: "chat" | "app";
  // The Contract panel on the right: what the app may do, in plain words.
  contract?: ReactNode;
  // The Until line beside the state, for an app that has an end.
  until?: ReactNode;
  // The app's own header for a running app: what it is, who uses it, when it
  // ends and the main actions. It replaces the top bar, and the views move to
  // a row of text tabs under it.
  overview?: ReactNode;
  children: ReactNode;
}) {
  const [chatOpen, setChatOpen] = useState(true);
  // With an overview the key facts are already on top, so the Contract opens
  // only when asked for.
  const [contractOpen, setContractOpen] = useState(
    () => !overview && (typeof window === "undefined" || window.innerWidth >= 1180),
  );
  const [pane, setPane] = useState<"chat" | "app">(initialPane);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setPane("app");
  }, [showApp]);
  useEffect(() => {
    // The editor covers the page; keep the page behind it from scrolling.
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      html.style.overflow = before;
    };
  }, []);
  // Text tabs. Arrow keys move between them, as in any tab list.
  const tabList = (textOnly: boolean) => (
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
      {tabs.map((t) => {
        const Icon = tabIcons[t.id];
        // In the top bar, Code and History are the quiet ones: icons only when narrow.
        const quiet = !textOnly && (t.id === "code" || t.id === "history");
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            className={"ed-tab" + (quiet ? " is-quiet" : "")}
            aria-label={quiet ? tabNames[t.id] : undefined}
            title={quiet ? tabNames[t.id] : undefined}
            onClick={() => onTab(t.id)}
          >
            {!textOnly && <Icon size={15} aria-hidden="true" />}
            <span className="ed-tab-name">{tabNames[t.id]}</span>
            {t.count !== undefined && (
              <span className="ed-count">{t.count.toLocaleString()}</span>
            )}
          </button>
        );
      })}
    </div>
  );
  const deviceGroup = (
    tab === "preview" && (
      <div className="ed-device" role="group" aria-label="Preview width">
        <button
          type="button"
          className="ed-icon"
          aria-pressed={device === "desktop"}
          aria-label="Desktop width"
          title="Desktop width"
          onClick={() => onDevice("desktop")}
        >
          <Monitor size={16} />
        </button>
        <button
          type="button"
          className="ed-icon"
          aria-pressed={device === "phone"}
          aria-label="Phone width"
          title="Phone width"
          onClick={() => onDevice("phone")}
        >
          <Smartphone size={16} />
        </button>
      </div>
    )
  );
  const contractToggle = (labelled: boolean) =>
    contract && (
      <button
        type="button"
        className={labelled ? "ed-toggle ed-contract-toggle" : "ed-icon ed-contract-toggle"}
        aria-pressed={contractOpen}
        aria-label={labelled ? undefined : contractOpen ? "Hide the contract" : "Show the contract"}
        title={contractOpen ? "Hide the contract" : "Show the contract"}
        onClick={() => setContractOpen((v) => !v)}
      >
        {contractOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
        {labelled && "Contract"}
      </button>
    );
  return (
    <section
      className={
        "ed" +
        (overview ? " has-overview" : "") +
        (chatOpen ? "" : " is-chat-hidden") +
        (pane === "app" ? " is-pane-app" : " is-pane-chat")
      }
      aria-label={label}
    >
      {overview ? (
        <>
          {overview}
          <div className="ed-viewbar">
            <button
              type="button"
              className="ed-toggle ed-chat-toggle"
              aria-pressed={chatOpen}
              title={chatOpen ? "Hide chat" : "Show chat"}
              onClick={() => setChatOpen((v) => !v)}
            >
              {chatOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
              Chat
            </button>
            {tabList(true)}
            <span className="ed-viewbar-end">
              {deviceGroup}
              {contractToggle(true)}
            </span>
          </div>
        </>
      ) : (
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
            <span className={"ed-state is-" + tone}>{state}</span>
            {until && <span className="ed-until">{until}</span>}
          </div>
          <div className="ed-mid">
            <button
              type="button"
              className="ed-icon ed-chat-toggle"
              aria-pressed={!chatOpen}
              aria-label={chatOpen ? "Hide chat" : "Show chat"}
              title={chatOpen ? "Hide chat" : "Show chat"}
              onClick={() => setChatOpen((v) => !v)}
            >
              {chatOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
            </button>
            {tabList(false)}
            {deviceGroup}
            {openHref && (
              <a
                className="ed-icon"
                href={openHref}
                target="_blank"
                rel="noreferrer"
                aria-label="Open in a new tab"
                title="Open in a new tab"
              >
                <ExternalLink size={16} />
              </a>
            )}
          </div>
          <div className="ed-right">
            {contractToggle(false)}
            {more}
            {primary}
          </div>
        </header>
      )}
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
        <button
          type="button"
          aria-pressed={pane === "app"}
          onClick={() => setPane("app")}
        >
          <Eye size={16} aria-hidden="true" />
          App
        </button>
      </nav>
    </section>
  );
}
