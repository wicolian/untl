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
  children: ReactNode;
}) {
  const [chatOpen, setChatOpen] = useState(true);
  const [contractOpen, setContractOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 1180,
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
          <div className="ed-tabs" role="tablist" aria-label="View">
            {tabs.map((t) => {
              const Icon = tabIcons[t.id];
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  // Code and History are the quiet ones: icons only when narrow.
                  className={
                    "ed-tab" +
                    (t.id === "code" || t.id === "history" ? " is-quiet" : "")
                  }
                  aria-label={
                    t.id === "code" || t.id === "history" ? tabNames[t.id] : undefined
                  }
                  title={tabNames[t.id]}
                  onClick={() => onTab(t.id)}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span className="ed-tab-name">{tabNames[t.id]}</span>
                  {t.count !== undefined && (
                    <span className="ed-count">{t.count.toLocaleString()}</span>
                  )}
                </button>
              );
            })}
          </div>
          {tab === "preview" && (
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
              <ExternalLink size={16} />
            </a>
          )}
        </div>
        <div className="ed-right">
          {contract && (
            <button
              type="button"
              className="ed-icon ed-contract-toggle"
              aria-pressed={contractOpen}
              aria-label={contractOpen ? "Hide the contract" : "Show the contract"}
              title={contractOpen ? "Hide the contract" : "Show the contract"}
              onClick={() => setContractOpen((v) => !v)}
            >
              {contractOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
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
